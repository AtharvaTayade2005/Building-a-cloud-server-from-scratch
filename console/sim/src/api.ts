// The fake Proxmox API: only the calls the console makes, with the same permission checks and the same
// awkward behaviour (errors in the HTTP status line, a half-copied VM that the token cannot see, ...).
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { bridgePath, hasPriv, permissionsOf } from './acl.js';
import type { Injections } from './control.js';
import { ApiError, badParam } from './errors.js';
import { agentInterfaces, isTimeframe, rrdData, usageOf } from './features.js';
import { allocate, DISK_KEY, removeKey, replaceDisk } from './disks.js';
import { snapshotRoute } from './snapshots.js';
import { backupRoute } from './backups.js';
import { firewallRoute } from './firewall.js';
import { serveRfb } from './rfb.js';
import { applyPending, BRIDGES, GIB, listedStatus, memoryBytes, POOL, setStatus, STORAGE, TEMPLATE_POOL, type SimState, type SimVm } from './state.js';
import type { TaskPlan, TaskRunner } from './tasks.js';

export interface LoggedRequest {
  time: number;
  method: string;
  /** Path below /api2/json, without the query. */
  path: string;
  /** Parameter names from the query and the body. */
  params: string[];
  /** Every VM ID the request names. */
  vmids: number[];
  /** Parameter values, secrets left out. */
  values: Record<string, string>;
}

export interface ApiDeps {
  state: SimState;
  injections: Injections;
  tasks: TaskRunner;
  requests: LoggedRequest[];
  tokenId: string;
  tokenSecret: string;
  cloneMs: number;
  otherMs: number;
  vncTtlMs: number;
  statusLagMs: number;
  rebootStartMs: number;
}

/** Thrown to cut the connection without any reply, like a network failure. */
class DropConnection extends Error {}

interface Call {
  method: string;
  path: string;
  params: Map<string, string>;
}

const SECRET_PARAMS = new Set(['cipassword', 'vncticket', 'password']);
const CLONE_PARAMS = new Set(['newid', 'name', 'description', 'pool', 'snapname', 'storage', 'format', 'full', 'target', 'bwlimit']);
/** As Proxmox prints a network line back: the model first, every other setting sorted by name. */
const printNet = (line: string) => {
  const [model = '', ...rest] = line.split(',');
  return [model, ...rest.sort()].join(',');
};
const SSH_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9-]+) [A-Za-z0-9+/]+={0,2}( .*)?$/;

export function createApi(deps: ApiDeps) {
  const { injections, tasks, state: state_ } = deps;
  // `state` is replaced piece by piece on reset, so always read through the object.
  const state = state_;
  const vncPorts = new Map<number, { vmid: number; ticket: string; password: string; expires: number }>();
  const screens = new Map<WebSocket, number>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024, handleProtocols: () => 'binary' });
  let vncCounter = 0;

  const requirePriv = (path: string, priv: string) => {
    if (!hasPriv(state, path, priv)) throw new ApiError(403, `Permission check failed (${path}, ${priv})`);
  };

  const needNode = (node: string) => {
    const n = state.nodes.get(node);
    if (!n) throw new ApiError(500, `no such cluster node '${node}'`);
    if (!n.online || injections.take('node_offline', { node })) throw new ApiError(595, 'No route to host');
  };

  const vmOn = (node: string, vmid: number): SimVm => {
    const vm = state.vms.get(vmid);
    if (!vm || vm.node !== node) {
      throw new ApiError(500, `Configuration file 'nodes/${node}/qemu-server/${vmid}.conf' does not exist`);
    }
    return vm;
  };

  const notLocked = (vm: SimVm) => {
    if (vm.lock) throw new ApiError(500, `VM is locked (${vm.lock})`);
  };

  /** Closes the screen of a VM that stopped or disappeared. */
  const vmChanged = (vm: SimVm) => {
    if (vm.status === 'running' && state.vms.has(vm.vmid)) return;
    for (const [ws, vmid] of screens) if (vmid === vm.vmid) ws.close();
  };

  /** Every task goes through here, so any kind of task can be made to fail. */
  const startTask = (node: string, type: string, id: string, plan: TaskPlan): string => {
    const injected = injections.take('task_fail', { vmid: Number(id), path: type }) ? `${type} failed: unexpected status` : undefined;
    return tasks.start(node, type, id, deps.tokenId, { ...plan, fail: plan.fail ?? injected });
  };

  const digestOf = (vm: SimVm) => createHash('sha1').update(JSON.stringify([vm.config, vm.pending ?? {}, vm.pendingDelete ?? []])).digest('hex');

  const newMac = () => `BC:24:11:${[...randomBytes(3)].map((b) => b.toString(16).padStart(2, '0')).join(':').toUpperCase()}`;

  function clone(node: string, source: SimVm, p: Map<string, string>): string {
    for (const key of p.keys()) if (!CLONE_PARAMS.has(key)) throw badParam(key, 'property is not defined in schema');
    const newid = Number(p.get('newid'));
    if (!Number.isInteger(newid) || newid < 100) throw badParam('newid', 'invalid VM ID');
    const full = p.get('full') === '1';
    const pool = p.get('pool');
    const storage = p.get('storage');
    if (!full && (storage !== undefined || p.has('format'))) throw badParam('storage', 'not allowed for linked clones');
    if (!full && !source.template) throw badParam('full', 'linked clone needs a template');
    requirePriv(`/vms/${source.vmid}`, 'VM.Clone');
    requirePriv(pool ? `/pool/${pool}` : `/vms/${newid}`, 'VM.Allocate');
    requirePriv(`/storage/${storage ?? STORAGE}`, 'Datastore.AllocateSpace');
    for (const [key, value] of Object.entries(source.config)) {
      const bridge = /^net\d+$/.test(key) ? /bridge=([^,]+)/.exec(String(value))?.[1] : undefined;
      if (bridge) requirePriv(bridgePath(bridge), 'SDN.Use');
    }
    const target = p.get('target') ?? node;
    needNode(target);
    const existing = state.vms.get(newid);
    if (existing) throw new ApiError(500, `unable to create VM ${newid} - VM ${newid} already exists on node '${existing.node}'`);

    const has = (kind: Parameters<Injections['take']>[0]) => injections.take(kind, { vmid: newid }) !== undefined;
    const fail = has('storage_lock_timeout')
      ? `clone failed: cfs-lock 'storage-${STORAGE}' error: 'storage-${STORAGE}'-locked command timed out - aborting`
      : has('clone_fail_clean') ? 'clone failed: copy failed: I/O error' : undefined;
    const partial = fail === undefined && has('clone_partial');
    const partialManaged = fail === undefined && !partial && has('clone_partial_managed');
    const extraNet = has('add_net_after_clone');

    // As in Proxmox: the ID is taken at once, but the VM is in no pool until the copy has finished.
    const vm: SimVm = { vmid: newid, node: target, status: 'stopped', template: false, lock: 'clone', config: {} };
    state.vms.set(newid, vm);
    const writeConfig = () => {
      const config = { ...source.config };
      for (const [key, value] of Object.entries(config)) {
        config[key] = String(value).replace(new RegExp(`(base|vm)-${source.vmid}-`), `vm-${newid}-`);
        if (/^net\d+$/.test(key)) config[key] = String(value).replace(/virtio=[0-9A-F:]+/i, `virtio=${newMac()}`);
        if (typeof value === 'number') config[key] = value;
      }
      config['name'] = p.get('name') ?? `VM ${newid}`;
      const description = p.get('description');
      if (description !== undefined) config['description'] = `${description}\n`;
      vm.config = config;
    };
    const addToPool = () => {
      delete vm.lock;
      if (pool) vm.pool = pool;
      if (extraNet) vm.config['net1'] = `virtio=${newMac()},bridge=vmbr0`;
    };

    return startTask(node, 'qmclone', String(source.vmid), {
      durationMs: deps.cloneMs,
      fail: partial || partialManaged ? 'clone failed: unexpected status' : fail,
      onStep(fraction) {
        if (fraction === 0.6) writeConfig();
        return `transferred ${(32 * fraction).toFixed(1)} GiB of 32.0 GiB (${(100 * fraction).toFixed(2)}%)`;
      },
      onOk() {
        writeConfig();
        addToPool();
      },
      onFail() {
        if (partial) writeConfig();
        else if (partialManaged) {
          writeConfig();
          addToPool();
        } else if (state.vms.get(newid) === vm) state.vms.delete(newid);
      },
    });
  }

  function setConfig(vm: SimVm, p: Map<string, string>): null {
    const perm = (priv: string) => requirePriv(`/vms/${vm.vmid}`, priv);
    const updates: Record<string, string | number> = {};
    const digest = p.get('digest');
    const force = p.get('force') === '1';
    const removed = p.get('delete')?.split(',') ?? [];
    const added: [string, number][] = [];
    for (const [key, value] of p) {
      if (key === 'digest' || key === 'force') continue;
      if (key === 'delete') {
        for (const k of removed) {
          if (!DISK_KEY.test(k)) throw badParam('delete', `only disks can be deleted here, not '${k}'`);
          perm('VM.Config.Disk');
          if (force || k.startsWith('unused')) requirePriv(`/storage/${STORAGE}`, 'Datastore.AllocateSpace');
        }
      } else if (/^scsi\d+$/.test(key)) {
        perm('VM.Config.Disk');
        const wanted = /^([A-Za-z0-9_.-]+):(\d+)$/.exec(value);
        if (!wanted || !state.storages.has(wanted[1] as string)) throw badParam(key, 'invalid disk specification');
        requirePriv(`/storage/${wanted[1]}`, 'Datastore.AllocateSpace');
        added.push([key, Number(wanted[2])]);
      } else if (key === 'cores' || key === 'sockets' || key === 'memory') {
        perm(key === 'memory' ? 'VM.Config.Memory' : 'VM.Config.CPU');
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) throw badParam(key, 'invalid number');
        updates[key] = n;
      } else if (/^net\d+$/.test(key)) {
        perm('VM.Config.Network');
        const bridge = /bridge=([^,]+)/.exec(value)?.[1];
        if (!bridge || !BRIDGES.includes(bridge)) throw badParam(key, 'no such bridge');
        requirePriv(bridgePath(bridge), 'SDN.Use');
        updates[key] = printNet(/^virtio(,|$)/.test(value) ? value.replace(/^virtio/, `virtio=${newMac()}`) : value);
      } else if (key === 'ciuser' || key === 'cipassword' || /^ipconfig\d+$/.test(key)) {
        perm('VM.Config.Cloudinit');
        updates[key] = value;
      } else if (key === 'sshkeys') {
        perm('VM.Config.Cloudinit');
        // Proxmox's "urlencoded" format: the value must still be encoded after the form body was decoded.
        if (!/^[-%a-zA-Z0-9_.!~*'()]*$/.test(value)) throw badParam(key, 'invalid format - value is not urlencoded');
        let decoded: string;
        try {
          decoded = decodeURIComponent(value);
        } catch {
          throw badParam(key, 'invalid urlencoded string');
        }
        const lines = decoded.split('\n').filter((l) => l.trim() !== '');
        if (lines.length === 0 || !lines.every((l) => SSH_KEY.test(l.trim()))) throw badParam(key, 'invalid SSH public key');
        updates[key] = value;
      } else if (key === 'name' || key === 'description' || key === 'agent') {
        perm('VM.Config.Options');
        updates[key] = value;
      } else if (key === 'onboot') {
        perm('VM.Config.Options');
        if (value !== '0' && value !== '1') throw badParam(key, 'type check (boolean) failed');
        updates[key] = Number(value);
      } else if (key === 'boot') {
        perm('VM.Config.Disk');
        updates[key] = value;
      } else {
        throw badParam(key, 'property is not defined in schema and the schema does not allow additional properties');
      }
    }
    // Proxmox holds a lock on the config file while a volume is being freed.
    if (vm.freeing) throw new ApiError(500, `can't lock file '/var/lock/qemu-server/lock-${vm.vmid}.conf' - got timeout`);
    notLocked(vm);
    if (injections.take('configure_fail', { vmid: vm.vmid })) throw new ApiError(500, 'unable to write VM config: cluster not ready - no quorum?');
    if (digest !== undefined && digest !== digestOf(vm)) throw new ApiError(500, 'detected modified configuration - file changed by other user? Try again.');
    const slow = removed.length > 0 ? injections.take('delete_pending', { vmid: vm.vmid }) : undefined;
    if (slow) {
      // Proxmox writes the pending delete first and frees the volume afterwards, in the same request.
      vm.pendingDelete = [...removed];
      if (slow.ms === undefined) throw new ApiError(500, 'rbd error: rbd: error: image still has watchers');
      vm.freeing = true;
      setTimeout(() => {
        for (const key of removed) removeKey(vm, key, force);
        delete vm.pendingDelete;
        delete vm.freeing;
      }, slow.ms).unref();
    } else {
      for (const key of removed) removeKey(vm, key, force);
      if (removed.length > 0) delete vm.pendingDelete;
    }
    for (const [key, sizeGb] of added) replaceDisk(vm, key, allocate(vm, STORAGE, sizeGb));
    for (const [key, value] of Object.entries(updates)) {
      // CPU and memory changes to a running VM wait for its next start. Disks and network cards are plugged in at once.
      const waits = vm.status === 'running' && /^(cores|sockets|memory)$/.test(key);
      if (waits) vm.pending = { ...vm.pending, [key]: value };
      else {
        vm.config[key] = value;
        delete vm.pending?.[key];
      }
    }
    return null;
  }

  function resize(vm: SimVm, p: Map<string, string>): string {
    requirePriv(`/vms/${vm.vmid}`, 'VM.Config.Disk');
    notLocked(vm);
    const disk = p.get('disk') ?? '';
    const current = String(vm.config[disk] ?? '');
    const size = /size=(\d+)G/.exec(current);
    if (!size) throw badParam('disk', `disk '${disk}' does not exist`);
    const wanted = /^(\+?)(\d+)G$/.exec(p.get('size') ?? '');
    if (!wanted) throw badParam('size', 'invalid size');
    const next = wanted[1] ? Number(size[1]) + Number(wanted[2]) : Number(wanted[2]);
    if (next < Number(size[1])) throw new ApiError(500, 'shrinking disks is not supported');
    const fail = injections.take('resize_fail', { vmid: vm.vmid }) ? "resize failed: rbd error: (28) No space left on device" : undefined;
    return startTask(vm.node, 'resize', String(vm.vmid), {
      durationMs: deps.otherMs,
      fail,
      onOk: () => (vm.config[disk] = current.replace(/size=\d+G/, `size=${next}G`)),
    });
  }

  type Power = 'start' | 'shutdown' | 'stop' | 'reboot' | 'reset' | 'suspend' | 'resume';

  function power(vm: SimVm, action: Power): string {
    requirePriv(`/vms/${vm.vmid}`, 'VM.PowerMgmt');
    if (vm.template) throw new ApiError(500, "you can't start a VM if it's a template");
    if (action === 'start' && vm.status === 'running') throw new ApiError(500, `VM ${vm.vmid} already running`);
    if (['reboot', 'reset', 'suspend', 'resume'].includes(action) && vm.status !== 'running') throw new ApiError(500, `VM ${vm.vmid} not running`);
    if (action === 'reboot' && vm.paused) throw new ApiError(500, 'VM is paused - cannot shutdown');
    // As in Proxmox: a lock is noticed by the task itself, not by the request that starts it.
    let fail = vm.lock ? `VM is locked (${vm.lock})` : undefined;
    if (action === 'start' && injections.take('start_fail', { vmid: vm.vmid })) fail = 'start failed: QEMU exited with code 1';
    if (action === 'shutdown' && vm.paused) fail = 'VM is paused - cannot shutdown';
    if ((action === 'shutdown' || action === 'reboot') && injections.take('shutdown_timeout', { vmid: vm.vmid })) {
      fail = 'VM quit/powerdown failed - got timeout';
    }
    const type = action === 'suspend' ? 'qmpause' : `qm${action}`;
    return startTask(vm.node, type, String(vm.vmid), {
      durationMs: deps.otherMs,
      fail,
      onOk() {
        if (action === 'suspend') vm.paused = true;
        else if (action === 'resume') delete vm.paused;
        else if (action === 'reset') delete vm.paused;
        else if (action === 'reboot') {
          // As in Proxmox: the task is over once the guest is off. Its event daemon starts it again afterwards.
          setStatus(vm, 'stopped', deps.statusLagMs);
          setTimeout(() => {
            if (state.vms.get(vm.vmid) !== vm) return;
            applyPending(vm);
            setStatus(vm, 'running', deps.statusLagMs);
          }, deps.rebootStartMs).unref();
        } else {
          if (action === 'start') applyPending(vm);
          setStatus(vm, action === 'start' ? 'running' : 'stopped', deps.statusLagMs);
        }
        vmChanged(vm);
      },
    });
  }

  function destroy(vm: SimVm): string {
    requirePriv(`/vms/${vm.vmid}`, 'VM.Allocate');
    if (vm.status === 'running') throw new ApiError(500, `VM ${vm.vmid} is running - destroy failed`);
    const fail = vm.lock
      ? `VM is locked (${vm.lock})`
      : injections.take('delete_fail', { vmid: vm.vmid }) ? 'rbd error: image is still being used' : undefined;
    return startTask(vm.node, 'qmdestroy', String(vm.vmid), {
      durationMs: deps.otherMs,
      fail,
      onOk() {
        state.vms.delete(vm.vmid);
        vmChanged(vm);
      },
    });
  }

  function vncProxy(vm: SimVm) {
    requirePriv(`/vms/${vm.vmid}`, 'VM.Console');
    if (vm.status !== 'running') throw new ApiError(500, `VM ${vm.vmid} not running`);
    vncCounter += 1;
    const port = 5900 + (vncCounter % 100);
    const password = randomBytes(6).toString('base64url');
    // With generate-password Proxmox puts the password in front of the ticket.
    const ticket = `${password}:PVEVNC:${Date.now().toString(16).toUpperCase()}::${randomBytes(48).toString('base64')}`;
    vncPorts.set(port, { vmid: vm.vmid, ticket, password, expires: Date.now() + deps.vncTtlMs });
    return { port: String(port), ticket, password, user: deps.tokenId };
  }

  function listResources() {
    const out = [];
    for (const vm of state.vms.values()) {
      if (!hasPriv(state, `/vms/${vm.vmid}`, 'VM.Audit')) continue;
      const online = state.nodes.get(vm.node)?.online ?? false;
      out.push({
        id: `qemu/${vm.vmid}`,
        type: 'qemu',
        vmid: vm.vmid,
        node: vm.node,
        name: String(vm.config['name'] ?? `VM ${vm.vmid}`),
        status: online ? listedStatus(vm) : 'unknown',
        template: vm.template ? 1 : 0,
        maxmem: memoryBytes(vm),
        maxdisk: 32 * GIB,
        ...(vm.lock ? { lock: vm.lock } : {}),
        ...(vm.pool && hasPriv(state, `/pool/${vm.pool}`, 'Pool.Audit') ? { pool: vm.pool } : {}),
      });
    }
    return out;
  }

  /** One line per storage and online node, only for storages the token has a right on. */
  function listStorages() {
    const out = [];
    for (const [storage, s] of state.storages) {
      const path = `/storage/${storage}`;
      if (!['Datastore.Audit', 'Datastore.AllocateSpace'].some((priv) => hasPriv(state, path, priv))) continue;
      for (const [node, n] of state.nodes) {
        out.push({
          id: `storage/${node}/${storage}`,
          type: 'storage',
          storage,
          node,
          status: n.online ? s.status : 'unknown',
          content: s.content,
          plugintype: s.plugintype,
          disk: s.used,
          maxdisk: s.total,
          shared: s.shared ? 1 : 0,
        });
      }
    }
    return out;
  }

  /** Like Proxmox, networks the token may neither use nor see are left out, not refused. */
  function listBridges() {
    return BRIDGES.filter((b) => ['SDN.Use', 'SDN.Audit'].some((priv) => hasPriv(state, bridgePath(b), priv))).map((iface) => ({
      iface,
      type: iface.startsWith('vmbr') ? 'bridge' : 'vnet',
    }));
  }

  function route(call: Call): unknown {
    const { method, path, params } = call;
    const backups = backupRoute({
      state, method, path, params, requirePriv, startTask, needNode, otherMs: deps.otherMs, vmChanged,
      breaks: (vmid) => injections.take('restore_breaks_vm', { vmid }) !== undefined,
      queuedMs: (vmid) => injections.take('backup_queued', { vmid })?.ms ?? 0,
      unprotected: (vmid) => injections.take('protect_fail', { vmid }) !== undefined,
    });
    if (backups !== undefined) return backups;
    let m: RegExpExecArray | null;
    if (method === 'GET' && path === '/version') return { version: state.version, release: state.version.replace(/\.\d+$/, '') };
    if (method === 'GET' && path === '/access/permissions') return permissionsOf(state);
    if (method === 'GET' && path === '/pools') {
      return [POOL, TEMPLATE_POOL].filter((p) => hasPriv(state, `/pool/${p}`, 'Pool.Audit')).map((poolid) => ({ poolid }));
    }
    if (method === 'GET' && path === '/cluster/resources') return params.get('type') === 'storage' ? listStorages() : listResources();
    if ((m = /^\/nodes\/([^/]+)\/network$/.exec(path)) && method === 'GET') {
      needNode(m[1] as string);
      return listBridges();
    }
    if (method === 'GET' && path === '/nodes') {
      return [...state.nodes].map(([node, n]) => [node, n.online && !injections.isDown(node)] as const).map(([node, online]) => ({
        node,
        status: online ? 'online' : 'offline',
        // Without Sys.Audit, Proxmox gives names and nothing else.
        ...(online && hasPriv(state, `/nodes/${node}`, 'Sys.Audit')
          ? { cpu: 0.07, maxcpu: 32, mem: 41 * GIB, maxmem: 128 * GIB, uptime: 93_000 }
          : {}),
      }));
    }
    if (method === 'GET' && path === '/cluster/ceph/status') {
      if (!['Sys.Audit', 'Datastore.Audit'].some((priv) => hasPriv(state, '/', priv))) requirePriv('/', 'Sys.Audit');
      const { health, checks, osdsUp, osdsTotal } = state.ceph;
      return {
        health: { status: health, checks: Object.fromEntries(checks.map((message, i) => [`CHECK_${i}`, { summary: { message } }])) },
        osdmap: { num_osds: osdsTotal, num_up_osds: osdsUp },
        monmap: { mons: [{ name: 'pve1', addr: '192.0.2.11:6789/0' }] },
      };
    }
    if (method === 'GET' && path === '/cluster/firewall/options') {
      requirePriv('/', 'Sys.Audit');
      return state.clusterFirewall ? { enable: 1 } : {};
    }
    if (method === 'GET' && path === '/cluster/nextid') {
      const vmid = Number(params.get('vmid'));
      if (state.vms.has(vmid)) throw badParam('vmid', `VM ${vmid} already exists`);
      return String(vmid);
    }
    if ((m = /^\/nodes\/([^/]+)\/tasks$/.exec(path)) && method === 'GET') {
      const node = m[1] as string;
      needNode(node);
      const type = params.get('typefilter');
      return [...tasks.tasks.values()]
        .filter((t) => t.node === node && (!type || t.type === type))
        // Without Sys.Audit a token sees only its own tasks.
        .filter((t) => t.user === deps.tokenId || hasPriv(state, `/nodes/${node}`, 'Sys.Audit'))
        .filter((t) => (!params.has('vmid') || t.id === params.get('vmid')) && t.starttime >= Number(params.get('since') ?? 0))
        .reverse()
        .slice(0, Number(params.get('limit') ?? 50))
        .map((t) => ({
          upid: t.upid, node: t.node, type: t.type, id: t.id, user: t.user, starttime: t.starttime,
          ...(t.running ? {} : { endtime: t.endtime, status: t.exitstatus }),
        }));
    }
    if ((m = /^\/nodes\/([^/]+)\/tasks\/([^/]+)(\/status|\/log)?$/.exec(path))) {
      const node = m[1] as string;
      needNode(node);
      const task = tasks.tasks.get(decodeURIComponent(m[2] as string));
      if (!task || task.node !== node) throw new ApiError(400, 'no such task');
      if (method === 'DELETE' && !m[3]) return tasks.abort(task.upid), null;
      if (method === 'GET' && m[3] === '/status') {
        return {
          upid: task.upid,
          node,
          type: task.type,
          id: task.id,
          status: task.running ? 'running' : 'stopped',
          ...(task.exitstatus ? { exitstatus: task.exitstatus } : {}),
        };
      }
      if (method === 'GET' && m[3] === '/log') {
        const start = Number(params.get('start') ?? 0);
        const limit = Number(params.get('limit') ?? 50);
        return task.log.slice(start, start + limit).map((t, i) => ({ n: start + i + 1, t }));
      }
    }
    if ((m = /^\/nodes\/([^/]+)\/qemu\/(\d+)(\/.*)?$/.exec(path))) {
      const node = m[1] as string;
      const vmid = Number(m[2]);
      const sub = m[3] ?? '';
      needNode(node);
      // Proxmox checks the permission first, so an unknown or foreign ID gives 403, not "not found".
      requirePriv(`/vms/${vmid}`, sub === '/clone' ? 'VM.Clone' : 'VM.Audit');
      const vm = vmOn(node, vmid);
      if (method === 'GET' && sub === '/config') {
        const current = params.get('current') === '1';
        const shown = Object.fromEntries(Object.entries(vm.config).filter(([k]) => current || !vm.pendingDelete?.includes(k)));
        return {
          ...shown,
          // Without current=1 Proxmox shows the settings as they will be after the next start.
          ...(current ? {} : vm.pending),
          ...(vm.config['cipassword'] !== undefined ? { cipassword: '**********' } : {}),
          ...(vm.template ? { template: 1 } : {}),
          ...(vm.lock ? { lock: vm.lock } : {}),
          digest: digestOf(vm),
        };
      }
      if (method === 'GET' && sub === '/status/current') {
        const qmpstatus = vm.paused ? 'paused' : vm.status;
        return { vmid, status: vm.status, qmpstatus, name: vm.config['name'], ...usageOf(vm), ...(vm.lock ? { lock: vm.lock } : {}) };
      }
      if (method === 'GET' && sub === '/rrddata') {
        const timeframe = params.get('timeframe') ?? '';
        if (!isTimeframe(timeframe)) throw badParam('timeframe', 'value is not one of hour, day, week, month, year');
        return rrdData(vm, timeframe);
      }
      if (method === 'GET' && sub === '/agent/network-get-interfaces') {
        requirePriv(`/vms/${vmid}`, 'VM.GuestAgent.Audit');
        if (vm.status !== 'running') throw new ApiError(500, `VM ${vmid} is not running`);
        if (vm.agent?.down) throw new ApiError(500, 'QEMU guest agent is not running');
        return agentInterfaces(vm);
      }
      const vmCall = {
        state, vm, method, sub, params, requirePriv, startTask, otherMs: deps.otherMs, vmChanged,
        faulty: (kind: 'snapshot_half' | 'snapshot_delete_half') => injections.take(kind, { vmid }) !== undefined,
      };
      const snapshot = snapshotRoute(vmCall);
      const answer = snapshot === undefined ? firewallRoute(vmCall) : snapshot;
      if (answer !== undefined) return answer;
      if (method === 'PUT' && sub === '/config') return setConfig(vm, params);
      if (method === 'PUT' && sub === '/resize') return resize(vm, params);
      if (method === 'POST' && sub === '/clone') return clone(node, vm, params);
      if (method === 'DELETE' && sub === '') return destroy(vm);
      const action = /^\/status\/(start|shutdown|stop|reboot|reset|suspend|resume)$/.exec(sub)?.[1] as Power | undefined;
      if (method === 'POST' && action) return power(vm, action);
      if (method === 'POST' && sub === '/vncproxy') return vncProxy(vm);
    }
    throw new ApiError(501, `Method '${method} ${path}' not implemented`);
  }

  const authorized = (req: IncomingMessage) => req.headers.authorization === `PVEAPIToken=${deps.tokenId}=${deps.tokenSecret}`;

  function record(call: Call): void {
    const vmids = new Set<number>();
    const inPath = /\/qemu\/(\d+)/.exec(call.path);
    if (inPath) vmids.add(Number(inPath[1]));
    for (const key of ['vmid', 'newid']) if (call.params.has(key)) vmids.add(Number(call.params.get(key)));
    deps.requests.push({
      time: Date.now(),
      method: call.method,
      path: call.path,
      params: [...call.params.keys()],
      vmids: [...vmids],
      values: Object.fromEntries([...call.params].filter(([k]) => !SECRET_PARAMS.has(k))),
    });
    if (deps.requests.length > 20000) deps.requests.splice(0, 10000);
  }

  async function readCall(req: IncomingMessage): Promise<Call> {
    const url = new URL(req.url ?? '/', 'http://sim');
    const params = new Map<string, string>(url.searchParams);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 1 << 20) throw new ApiError(413, 'request too large');
      chunks.push(chunk as Buffer);
    }
    for (const [k, v] of new URLSearchParams(Buffer.concat(chunks).toString())) params.set(k, v);
    return { method: req.method ?? 'GET', path: url.pathname.replace(/^\/api2\/json/, ''), params };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, message: string, body: unknown) => {
      if (res.destroyed) return;
      const text = JSON.stringify(body);
      // Proxmox puts the error text in the status line, which must be a single line of plain characters.
      res.writeHead(status, message.replace(/[^\x20-\x7e]/g, ' '), {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(text),
        connection: 'close',
      });
      res.end(text);
    };
    try {
      const call = await readCall(req);
      record(call);
      const vmid = Number(/\/qemu\/(\d+)/.exec(call.path)?.[1] ?? call.params.get('newid') ?? call.params.get('vmid'));
      if (injections.take('api_down', { path: call.path })) throw new DropConnection();
      const hold = injections.take('hold', { path: call.path, vmid, method: call.method });
      if (hold) {
        await delay(hold.ms ?? 1000);
        // The caller gave up while we were waiting: nothing happens.
        if (req.socket.destroyed) return;
      }
      if (!authorized(req)) throw new ApiError(401, 'No ticket or invalid token');
      const isClone = call.method === 'POST' && call.path.endsWith('/clone');
      const newid = Number(call.params.get('newid'));
      if (isClone && injections.take('clone_reply_lost_not_started', { vmid: newid })) throw new DropConnection();
      const lost = isClone && injections.take('clone_reply_lost_started', { vmid: newid }) !== undefined;
      const data = route(call);
      if (lost || (call.method !== 'GET' && injections.take('reply_lost', { path: call.path, vmid }))) throw new DropConnection();
      const slow = injections.take('slow', { path: call.path, vmid, method: call.method });
      if (slow) await delay(slow.ms ?? 1000);
      reply(200, 'OK', { data });
    } catch (err) {
      if (err instanceof DropConnection) return void req.socket.destroy();
      if (err instanceof ApiError) return reply(err.status, err.message, { data: null, errors: err.errors });
      reply(500, 'simulator error', { data: null, errors: {} });
      console.error(err);
    }
  }

  /** GET .../vncwebsocket: the VM's screen. */
  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (status: number, message: string) => {
      socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    socket.on('error', () => socket.destroy());
    const url = new URL(req.url ?? '/', 'http://sim');
    const m = /^\/api2\/json\/nodes\/([^/]+)\/qemu\/(\d+)\/vncwebsocket$/.exec(url.pathname);
    if (!m) return refuse(404, 'Not Found');
    const vmid = Number(m[2]);
    record({ method: 'GET', path: url.pathname.replace(/^\/api2\/json/, ''), params: new Map(url.searchParams) });
    if (!authorized(req)) return refuse(401, 'No ticket or invalid token');
    if (!hasPriv(state, `/vms/${vmid}`, 'VM.Console')) return refuse(403, 'Permission check failed');
    const port = Number(url.searchParams.get('port'));
    const entry = vncPorts.get(port);
    if (!entry || entry.vmid !== vmid || entry.ticket !== url.searchParams.get('vncticket')) return refuse(401, 'permission denied - invalid vnc ticket');
    vncPorts.delete(port); // one use only
    if (entry.expires < Date.now()) return refuse(500, 'connection timed out');
    const vm = state.vms.get(vmid);
    if (!vm || vm.node !== m[1] || vm.status !== 'running') return refuse(500, `VM ${vmid} not running`);
    wss.handleUpgrade(req, socket, head, (ws) => {
      screens.set(ws, vmid);
      ws.on('close', () => screens.delete(ws));
      serveRfb(ws, entry.password, String(vm.config['name'] ?? vmid));
    });
  }

  return {
    handle,
    upgrade,
    vmChanged,
    closeScreens() {
      for (const ws of screens.keys()) ws.terminate();
      screens.clear();
      vncPorts.clear();
    },
  };
}
