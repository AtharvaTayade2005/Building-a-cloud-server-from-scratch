// Talks to the Proxmox API with the console's token. It does one request per method and decides nothing;
// the rules about what may be touched live in guard.ts.
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import WebSocket from 'ws';
import type { MetricPoint, MetricRange, VmTask } from '../api-types.js';
import type { Config } from '../config.js';
import { redact } from '../security/redact.js';
import type { ManagedVm } from './guard.js';
import { taskSucceeded } from './parse.js';
import type { ClusterVm, VmConfig } from './types.js';

export class PveError extends Error {
  constructor(
    readonly status: number,
    readonly pveMessage: string,
    readonly fieldErrors: Record<string, string> = {},
  ) {
    super(pveMessage);
  }
}

/** No usable answer. `maybeSent` says whether Proxmox may have received (and acted on) the request. */
export class PveUnreachable extends Error {
  /** `code` is Node's error code (ECONNREFUSED, ERR_TLS_CERT_ALTNAME_INVALID, ...), if there was one. */
  constructor(message: string, readonly maybeSent: boolean, readonly code?: string) {
    super(message);
  }
}

export interface PveRule {
  pos: number;
  type: string;
  action: string;
  enable?: number;
  proto?: string;
  dport?: string;
  source?: string;
  digest: string;
}

export interface BackupEntry {
  volid: string;
  notes: string;
  size: number;
  /** Protected archives are left alone by the nightly job's pruning. */
  protected: boolean;
}

/** The figures are only there if the token has Sys.Audit on the node. */
export interface NodeStats {
  node: string;
  online: boolean;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  uptime?: number;
}

export interface CephStatus {
  health: string;
  messages: string[];
  osdsUp: number;
  osdsTotal: number;
}

export interface StorageInfo {
  storage: string;
  node?: string;
  status: string;
  content: string[];
  /** For example "rbd", "cephfs" or "pbs" (Proxmox Backup Server). */
  plugintype: string;
  /** Bytes. */
  used: number;
  total: number;
  shared: boolean;
}

/** The one way to make a client from the settings, so the server and preflight behave the same. */
export function clientFor(config: Config): ProxmoxClient {
  return new ProxmoxClient({
    baseUrl: config.pveApiUrl, ca: config.pveCa, tokenId: config.pveTokenId, tokenSecret: config.pveTokenSecret,
    timeoutMs: config.timing.requestTimeoutMs, pool: config.pvePool, storage: config.pveStorage, cloneMode: config.cloneMode,
    vmidMin: config.vmidMin, vmidMax: config.vmidMax,
  });
}

export interface CloneArgs {
  templateNode: string;
  templateVmid: number;
  newid: number;
  name: string;
  marker: string;
  target?: string;
}

export interface ClientOptions {
  baseUrl: URL;
  ca?: Buffer;
  tokenId: string;
  tokenSecret: string;
  timeoutMs: number;
  pool: string;
  storage: string;
  cloneMode: 'full' | 'linked';
  vmidMin: number;
  vmidMax: number;
}

const enc = encodeURIComponent;
const nodeOfUpid = (upid: string) => {
  const node = /^UPID:([A-Za-z0-9.-]+):/.exec(upid)?.[1];
  if (!node) throw new PveError(500, 'Proxmox returned a task ID the console does not understand');
  return node;
};
const RETRY_DELAYS = [500, 1000];

const numberOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const MAX_ADDRESSES = 8;

/** The guest controls what the agent says, so only real addresses that lead somewhere are kept. */
function usableAddresses(answer: unknown): string[] {
  const cards = (answer as { result?: unknown } | null)?.result;
  const found = new Set<string>();
  for (const card of Array.isArray(cards) ? cards : []) {
    const list = (card as { 'ip-addresses'?: unknown } | null)?.['ip-addresses'];
    for (const entry of Array.isArray(list) ? list : []) {
      const ip = (entry as { 'ip-address'?: unknown } | null)?.['ip-address'];
      if (typeof ip !== 'string' || ip.includes('%') || isIP(ip) === 0) continue;
      // Loopback, link-local and "no address" say nothing about how to reach the VM.
      if (/^(127\.|169\.254\.|0\.0\.0\.0$|::1?$|fe[89ab])/i.test(ip)) continue;
      found.add(ip);
    }
  }
  return [...found].slice(0, MAX_ADDRESSES);
}

export class ProxmoxClient {
  private readonly open = new Set<http.ClientRequest>();
  private closed = false;

  constructor(private readonly opts: ClientOptions) {}

  private get authorization(): string {
    return `PVEAPIToken=${this.opts.tokenId}=${this.opts.tokenSecret}`;
  }

  private clean(text: string): string {
    return redact(text, [this.opts.tokenSecret]).slice(0, 500);
  }

  private once(method: string, path: string, params?: Record<string, string>): Promise<unknown> {
    const url = new URL(`/api2/json${path}`, this.opts.baseUrl);
    const body = params && (method === 'POST' || method === 'PUT') ? new URLSearchParams(params).toString() : undefined;
    if (params && body === undefined) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const transport = url.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new PveUnreachable('the console is shutting down', false));
      let connected = false;
      const req = transport.request(url, {
        method,
        // A new connection each time: a stale kept-alive one would look like a lost reply.
        agent: false,
        ca: this.opts.ca,
        // Stated explicitly, so no environment setting can switch the certificate check off.
        rejectUnauthorized: true,
        headers: {
          authorization: this.authorization,
          ...(body === undefined
            ? {}
            : { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) }),
        },
      });
      this.open.add(req);
      const timer = setTimeout(() => req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), this.opts.timeoutMs);
      const done = () => {
        clearTimeout(timer);
        this.open.delete(req);
      };
      const fail = (err: Error) => {
        done();
        const { code } = err as NodeJS.ErrnoException;
        reject(new PveUnreachable(this.clean(`cannot reach Proxmox: ${err.message}`), connected, code));
      };
      req.on('socket', (socket) => socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => (connected = true)));
      req.on('error', fail);
      req.on('response', (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', fail);
        res.on('aborted', () => fail(new Error('connection lost')));
        res.on('end', () => {
          done();
          let json: { data?: unknown; errors?: Record<string, string> } = {};
          try {
            json = JSON.parse(Buffer.concat(chunks).toString()) as typeof json;
          } catch {
            if (res.statusCode === 200) return reject(new PveUnreachable('Proxmox sent an unreadable answer', true));
          }
          const status = res.statusCode ?? 0;
          if (status === 200) return resolve(json.data);
          const message = this.clean(res.statusMessage || `HTTP ${status}`);
          // 595-599 come from the node that forwards to another node: the outcome is not known.
          if (status >= 595) return reject(new PveUnreachable(message, true));
          const fields = Object.fromEntries(Object.entries(json.errors ?? {}).map(([k, v]) => [k, this.clean(String(v))]));
          reject(new PveError(status, message, fields));
        });
      });
      req.end(body);
    });
  }

  /** Reading is harmless to repeat. Changes (POST, PUT, DELETE) are never repeated here. */
  private async get(path: string, params?: Record<string, string>): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once('GET', path, params);
      } catch (err) {
        const wait = RETRY_DELAYS[attempt];
        if (!(err instanceof PveUnreachable) || wait === undefined || this.closed) throw err;
        await new Promise((r) => setTimeout(r, Math.min(wait, this.opts.timeoutMs)));
      }
    }
  }

  /** Cuts off every request in flight. */
  close(): void {
    this.closed = true;
    for (const req of this.open) req.destroy(new Error('the console is shutting down'));
  }

  async version(): Promise<{ version: string }> {
    const data = (await this.get('/version')) as { version?: unknown } | null;
    return { version: String(data?.version ?? '') };
  }

  /** The token's own rights: path, then privilege, then 1 if it also applies below that path. */
  async permissions(): Promise<Record<string, Record<string, number>>> {
    return (await this.get('/access/permissions')) as Record<string, Record<string, number>>;
  }

  /** Only the pools the token may see. */
  async listPools(): Promise<string[]> {
    return ((await this.get('/pools')) as { poolid: string }[]).map((p) => p.poolid);
  }

  /** One entry per storage and node; only storages the token has a right on. */
  async listStorages(): Promise<StorageInfo[]> {
    const data = (await this.get('/cluster/resources', { type: 'storage' })) as {
      type: string;
      storage: string;
      node?: string;
      status?: string;
      content?: string;
      plugintype?: string;
      disk?: number;
      maxdisk?: number;
      shared?: number;
    }[];
    return data
      .filter((s) => s.type === 'storage')
      .map((s) => ({
        storage: s.storage,
        node: s.node,
        status: s.status ?? 'unknown',
        content: (s.content ?? '').split(','),
        plugintype: s.plugintype ?? '',
        used: s.disk ?? 0,
        total: s.maxdisk ?? 0,
        shared: Boolean(s.shared),
      }));
  }

  /** Bridges and SDN networks of a node that the token may see. */
  async listBridges(node: string): Promise<string[]> {
    const data = (await this.get(`/nodes/${enc(node)}/network`, { type: 'any_bridge' })) as { iface: string }[];
    return data.map((n) => n.iface);
  }

  async listVms(): Promise<ClusterVm[]> {
    const data = (await this.get('/cluster/resources', { type: 'vm' })) as (Omit<ClusterVm, 'template'> & { type: string; template?: number })[];
    return data
      .filter((v) => v.type === 'qemu')
      .map((v) => ({
        vmid: Number(v.vmid),
        node: v.node,
        name: v.name ?? '',
        pool: v.pool,
        status: v.status,
        template: Boolean(v.template),
        lock: v.lock,
        maxmem: v.maxmem ?? 0,
      }));
  }

  /**
   * One VM's status and lock, asked from its node: always current. The status in listVms() can be about
   * 10 seconds old, so nothing may be decided from it.
   */
  async getStatus(node: string, vmid: number): Promise<{ status: string; qmpstatus?: string; lock?: string }> {
    const data = (await this.get(`/nodes/${enc(node)}/qemu/${vmid}/status/current`)) as { status: string; qmpstatus?: string; lock?: string };
    return { status: data.status, qmpstatus: data.qmpstatus, lock: data.lock };
  }

  async listNodes(): Promise<{ node: string; online: boolean }[]> {
    const data = (await this.get('/nodes')) as { node: string; status: string }[];
    return data.map((n) => ({ node: n.node, online: n.status === 'online' }));
  }

  async listNodeStats(): Promise<NodeStats[]> {
    const data = (await this.get('/nodes')) as (Omit<NodeStats, 'online'> & { status: string })[];
    return data.map(({ node, status, cpu, maxcpu, mem, maxmem, uptime }) => ({ node, online: status === 'online', cpu, maxcpu, mem, maxmem, uptime }));
  }

  /** Only chosen fields: the whole answer holds the addresses of the cluster. */
  async cephStatus(): Promise<CephStatus> {
    interface OsdMap { num_osds?: number; num_up_osds?: number }
    const data = (await this.get('/cluster/ceph/status')) as {
      health?: { status?: string; checks?: Record<string, { summary?: { message?: string } }> };
      osdmap?: OsdMap & { osdmap?: OsdMap };
    };
    // Older Ceph nests the map once more.
    const osds = data.osdmap?.osdmap ?? data.osdmap ?? {};
    const hide = (text: string) => text.replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/\d+)?|\[?\b([0-9a-f]{0,4}:){3,}[0-9a-f]{0,4}\]?/gi, '[address]');
    return {
      health: data.health?.status ?? 'unknown',
      messages: Object.values(data.health?.checks ?? {}).flatMap((c) => (c.summary?.message ? [hide(c.summary.message)] : [])),
      osdsUp: osds.num_up_osds ?? 0,
      osdsTotal: osds.num_osds ?? 0,
    };
  }

  async isVmidFree(vmid: number): Promise<boolean> {
    try {
      await this.get('/cluster/nextid', { vmid: String(vmid) });
      return true;
    } catch (err) {
      // Only "already in use" means taken. Anything else (for example next-id settings) is a real error.
      if (err instanceof PveError && /already (in use|exists)/i.test([err.pveMessage, ...Object.values(err.fieldErrors)].join(' '))) {
        return false;
      }
      throw err;
    }
  }

  /** The settings in force now or, with `pending`, as they will be after the next start. */
  async getConfig(node: string, vmid: number, pending = false): Promise<VmConfig> {
    return (await this.get(`/nodes/${enc(node)}/qemu/${vmid}/config`, pending ? undefined : { current: '1' })) as VmConfig;
  }

  async taskStatus(upid: string): Promise<{ running: boolean; exitstatus?: string }> {
    const data = (await this.get(`/nodes/${nodeOfUpid(upid)}/tasks/${enc(upid)}/status`)) as { status: string; exitstatus?: string };
    return data.status === 'running' ? { running: true } : { running: false, exitstatus: this.clean(data.exitstatus ?? 'unknown') };
  }

  async taskProgress(upid: string): Promise<number | null> {
    const log = (await this.get(`/nodes/${nodeOfUpid(upid)}/tasks/${enc(upid)}/log`, { start: '0', limit: '5000' })) as { t: string }[];
    for (let i = log.length - 1; i >= 0; i--) {
      const m = /\((\d+(?:\.\d+)?)%\)/.exec(log[i]?.t ?? '');
      if (m) return Math.min(100, Number(m[1]));
    }
    return null;
  }

  async listCloneTasks(node: string): Promise<{ upid: string; starttime: number }[]> {
    const data = (await this.get(`/nodes/${enc(node)}/tasks`, { typefilter: 'qmclone', source: 'all', limit: '100' })) as {
      upid: string;
      starttime: number;
    }[];
    return data.map((t) => ({ upid: t.upid, starttime: t.starttime }));
  }

  /**
   * This token's own tasks of one type for one VM number since the given time, newest first. Running and finished
   * ones. Who started a task is part of its ID, so another account's task is never taken for one of ours.
   */
  async ownTasks(node: string, vmid: number, type: string, sinceSeconds: number): Promise<{ upid: string; starttime: number }[]> {
    const data = (await this.get(`/nodes/${enc(node)}/tasks`, {
      typefilter: type, vmid: String(vmid), since: String(sinceSeconds), source: 'all', limit: '50',
    })) as { upid: string; type: string; id?: string; starttime: number }[];
    return data
      .filter((t) => t.type === type && Number(t.id) === vmid && t.starttime >= sinceSeconds && t.upid.split(':')[7] === this.opts.tokenId)
      .map((t) => ({ upid: t.upid, starttime: t.starttime }))
      .sort((a, b) => b.starttime - a.starttime);
  }

  async stopTask(upid: string): Promise<void> {
    await this.once('DELETE', `/nodes/${nodeOfUpid(upid)}/tasks/${enc(upid)}`);
  }

  private async task(method: string, path: string, params?: Record<string, string>): Promise<string> {
    const upid = await this.once(method, path, params);
    if (typeof upid !== 'string' || !upid.startsWith('UPID:')) throw new PveUnreachable('Proxmox did not return a task ID', true);
    return upid;
  }

  clone(a: CloneArgs): Promise<string> {
    if (a.newid < this.opts.vmidMin || a.newid > this.opts.vmidMax) throw new Error('refusing to create a VM outside the reserved range');
    const full = this.opts.cloneMode === 'full';
    return this.task('POST', `/nodes/${enc(a.templateNode)}/qemu/${a.templateVmid}/clone`, {
      newid: String(a.newid),
      name: a.name,
      description: a.marker,
      pool: this.opts.pool,
      full: full ? '1' : '0',
      // Proxmox refuses "storage" for linked clones.
      ...(full ? { storage: this.opts.storage } : {}),
      ...(a.target && a.target !== a.templateNode ? { target: a.target } : {}),
    });
  }

  // Everything below changes an existing VM and therefore accepts only a ManagedVm, which only the guard makes.

  private path(vm: ManagedVm): string {
    return `/nodes/${enc(vm.node)}/qemu/${vm.vmid}`;
  }

  async setConfig(vm: ManagedVm, params: Record<string, string>): Promise<void> {
    await this.once('PUT', `${this.path(vm)}/config`, params);
  }

  resize(vm: ManagedVm, disk: string, sizeGb: number): Promise<string> {
    return this.task('PUT', `${this.path(vm)}/resize`, { disk, size: `${sizeGb}G` });
  }

  start(vm: ManagedVm): Promise<string> {
    return this.task('POST', `${this.path(vm)}/status/start`);
  }

  shutdown(vm: ManagedVm, timeoutS: number): Promise<string> {
    return this.task('POST', `${this.path(vm)}/status/shutdown`, { timeout: String(timeoutS), forceStop: '0' });
  }

  stop(vm: ManagedVm): Promise<string> {
    return this.task('POST', `${this.path(vm)}/status/stop`);
  }

  /** Asks the guest to restart. */
  reboot(vm: ManagedVm, timeoutS: number): Promise<string> {
    return this.task('POST', `${this.path(vm)}/status/reboot`, { timeout: String(timeoutS) });
  }

  reset(vm: ManagedVm): Promise<string> {
    return this.task('POST', `${this.path(vm)}/status/reset`);
  }

  /** Pauses in memory. Suspending to disk is never asked for. */
  suspend(vm: ManagedVm): Promise<string> {
    return this.task('POST', `${this.path(vm)}/status/suspend`);
  }

  resume(vm: ManagedVm): Promise<string> {
    return this.task('POST', `${this.path(vm)}/status/resume`);
  }

  /** Disks only: the memory of a running VM is not saved. */
  createSnapshot(vm: ManagedVm, name: string): Promise<string> {
    return this.task('POST', `${this.path(vm)}/snapshot`, { snapname: name, vmstate: '0' });
  }

  deleteSnapshot(vm: ManagedVm, name: string): Promise<string> {
    return this.task('DELETE', `${this.path(vm)}/snapshot/${enc(name)}`);
  }

  rollback(vm: ManagedVm, name: string): Promise<string> {
    return this.task('POST', `${this.path(vm)}/snapshot/${enc(name)}/rollback`, { start: '0' });
  }

  async setFirewallOptions(vm: ManagedVm, options: Record<string, string>): Promise<void> {
    await this.once('PUT', `${this.path(vm)}/firewall/options`, options);
  }

  /** New rules go to the top of the list. */
  async addFirewallRule(vm: ManagedVm, rule: Record<string, string>): Promise<void> {
    await this.once('POST', `${this.path(vm)}/firewall/rules`, rule);
  }

  async deleteFirewallRule(vm: ManagedVm, pos: number, digest: string): Promise<void> {
    await this.once('DELETE', `${this.path(vm)}/firewall/rules/${pos}`, { digest });
  }

  /**
   * A backup the nightly job will not prune ("protected", and nothing else is removed). The note is how the
   * console finds it again.
   */
  backup(vm: ManagedVm, storage: string, note: string): Promise<string> {
    return this.task('POST', `/nodes/${enc(vm.node)}/vzdump`, {
      vmid: String(vm.vmid), storage, mode: 'snapshot', compress: 'zstd', remove: '0', protected: '1', 'notes-template': note,
    });
  }

  /** The address of one of this VM's own archives; anything else is refused. */
  private archive(vm: ManagedVm, volid: string): string {
    if (!volid.includes(`vzdump-qemu-${vm.vmid}-`)) throw new Error("refusing to touch another VM's backup");
    return `/nodes/${enc(vm.node)}/storage/${enc(volid.split(':')[0] as string)}/content/${enc(volid)}`;
  }

  async unprotectBackup(vm: ManagedVm, volid: string): Promise<void> {
    await this.once('PUT', this.archive(vm, volid), { protected: '0' });
  }

  /** A task ID, or null if Proxmox finished at once. */
  async deleteBackup(vm: ManagedVm, volid: string): Promise<string | null> {
    const upid = await this.once('DELETE', this.archive(vm, volid));
    return typeof upid === 'string' && upid.startsWith('UPID:') ? upid : null;
  }

  /** Replaces the VM's disks and settings with the backup's. The VM must be off. Never names a pool. */
  restore(vm: ManagedVm, volid: string): Promise<string> {
    this.archive(vm, volid);
    return this.task('POST', `/nodes/${enc(vm.node)}/qemu`, {
      vmid: String(vm.vmid), archive: volid, force: '1', storage: this.opts.storage, start: '0',
    });
  }

  destroy(vm: ManagedVm): Promise<string> {
    return this.task('DELETE', this.path(vm), { purge: '1', 'destroy-unreferenced-disks': '0' });
  }

  // Reads that need a ManagedVm, so that a reused VM number cannot show someone else's data.

  async usage(vm: ManagedVm): Promise<{ uptime: number | null; cpu: number | null; mem: number | null; maxmem: number | null }> {
    const d = (await this.get(`${this.path(vm)}/status/current`)) as Record<string, unknown>;
    return { uptime: numberOrNull(d['uptime']), cpu: numberOrNull(d['cpu']), mem: numberOrNull(d['mem']), maxmem: numberOrNull(d['maxmem']) };
  }

  /**
   * The names Proxmox has for this VM's snapshots. Proxmox writes the entry before it makes the volumes and marks it
   * with "snapstate" until they are all there, so only an unmarked entry can be rolled back to.
   */
  async listSnapshots(vm: ManagedVm): Promise<{ name: string; complete: boolean }[]> {
    const data = (await this.get(`${this.path(vm)}/snapshot`)) as { name: string; snapstate?: string }[];
    // "current" stands for the VM as it is now and is not a snapshot.
    return data.filter((s) => s.name !== 'current').map((s) => ({ name: s.name, complete: !s.snapstate }));
  }

  /** This VM number's archives. The token only sees those of VMs it has VM.Backup on. */
  async listBackups(vm: ManagedVm, storage: string): Promise<BackupEntry[]> {
    const data = (await this.get(`/nodes/${enc(vm.node)}/storage/${enc(storage)}/content`, {
      content: 'backup', vmid: String(vm.vmid),
    })) as { volid: string; notes?: string; size?: number; protected?: number }[];
    return data
      .filter((e) => e.volid.includes(`vzdump-qemu-${vm.vmid}-`))
      .map((e) => ({ volid: e.volid, notes: e.notes ?? '', size: e.size ?? 0, protected: Boolean(e.protected) }));
  }

  async firewallRules(vm: ManagedVm): Promise<PveRule[]> {
    return (await this.get(`${this.path(vm)}/firewall/rules`)) as PveRule[];
  }

  async firewallOptions(vm: ManagedVm): Promise<Record<string, string | number>> {
    return (await this.get(`${this.path(vm)}/firewall/options`)) as Record<string, string | number>;
  }

  /** Whether the whole cluster's firewall is on. Needs Sys.Audit on "/". The console only ever reads this. */
  async clusterFirewallOn(): Promise<boolean> {
    const data = (await this.get('/cluster/firewall/options')) as { enable?: number } | null;
    return Number(data?.enable ?? 0) > 0;
  }

  /** null if the guest agent cannot be asked: not installed, not running, or not permitted. */
  async agentAddresses(vm: ManagedVm): Promise<string[] | null> {
    try {
      return usableAddresses(await this.get(`${this.path(vm)}/agent/network-get-interfaces`));
    } catch (err) {
      if (err instanceof PveError || err instanceof PveUnreachable) return null;
      throw err;
    }
  }

  async metrics(vm: ManagedVm, timeframe: MetricRange): Promise<MetricPoint[]> {
    const data = (await this.get(`${this.path(vm)}/rrddata`, { timeframe, cf: 'AVERAGE' })) as Record<string, unknown>[];
    return data.map((p) => {
      const [cpu, mem, maxmem] = [numberOrNull(p['cpu']), numberOrNull(p['mem']), numberOrNull(p['maxmem'])];
      return {
        at: (numberOrNull(p['time']) ?? 0) * 1000,
        cpuPercent: cpu === null ? null : cpu * 100,
        memoryPercent: mem === null || !maxmem ? null : (mem / maxmem) * 100,
        diskRead: numberOrNull(p['diskread']),
        diskWrite: numberOrNull(p['diskwrite']),
        netIn: numberOrNull(p['netin']),
        netOut: numberOrNull(p['netout']),
      };
    });
  }

  /** The node's tasks for this VM number since the given time. `detail` is Proxmox's own text. */
  async tasksOf(vm: ManagedVm, node: string, sinceSeconds: number): Promise<VmTask[]> {
    const data = (await this.get(`/nodes/${enc(node)}/tasks`, {
      vmid: String(vm.vmid), since: String(sinceSeconds), source: 'all', limit: '50',
    })) as { type: string; id?: string; starttime: number; endtime?: number; status?: string }[];
    return data
      .filter((t) => Number(t.id) === vm.vmid && t.starttime >= sinceSeconds)
      .map((t) => {
        const result = t.status === undefined ? 'running' : taskSucceeded(t.status) ? 'ok' : 'failed';
        return {
          type: t.type,
          startedAt: t.starttime * 1000,
          endedAt: t.endtime === undefined ? null : t.endtime * 1000,
          result,
          detail: result === 'failed' ? this.clean(t.status as string) : null,
        };
      });
  }

  async vncProxy(vm: ManagedVm): Promise<{ port: number; ticket: string; password: string }> {
    const data = (await this.once('POST', `${this.path(vm)}/vncproxy`, { websocket: '1', 'generate-password': '1' })) as {
      port: string | number;
      ticket: string;
      password?: string;
    };
    return { port: Number(data.port), ticket: data.ticket, password: data.password ?? data.ticket.slice(0, 8) };
  }

  openVncSocket(vm: ManagedVm, p: { port: number; ticket: string }): WebSocket {
    const url = new URL(`/api2/json${this.path(vm)}/vncwebsocket`, this.opts.baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('port', String(p.port));
    url.searchParams.set('vncticket', p.ticket);
    return new WebSocket(url, 'binary', {
      ca: this.opts.ca,
      rejectUnauthorized: true,
      headers: { authorization: this.authorization },
      perMessageDeflate: false,
      handshakeTimeout: this.opts.timeoutMs,
      maxPayload: 16 * 1024 * 1024,
    });
  }
}
