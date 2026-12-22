// vzdump, the backup storage and restoring over a VM, with Proxmox's permission checks: an archive can be seen
// and removed only with Datastore.AllocateSpace on the storage and VM.Backup on the VM that it came from.
import { hasPriv } from './acl.js';
import { ApiError, badParam } from './errors.js';
import { setStatus, type SimBackup, type SimState } from './state.js';
import { lockedTask, type VmCall } from './snapshots.js';

export interface StorageCall extends Omit<VmCall, 'vm' | 'sub'> {
  path: string;
  needNode: (node: string) => void;
  /** Whether an injected fault applies to this VM's restore. */
  breaks: (vmid: number) => boolean;
  /** How long the next vzdump waits for the node's lock before it touches the VM. */
  queuedMs: (vmid: number) => number;
  /** Whether marking the next archive as protected fails. */
  unprotected: (vmid: number) => boolean;
}

const MAX_PROTECTED = 5;

const mayTouch = (state: SimState, b: SimBackup) =>
  hasPriv(state, `/vms/${b.vmid}`, 'VM.Backup') && hasPriv(state, `/storage/${b.storage}`, 'Datastore.AllocateSpace');

const needStorage = (state: SimState, storage: string) => {
  const found = state.storages.get(storage);
  if (!found) throw new ApiError(500, `storage '${storage}' does not exist`);
  return found;
};

function vzdump(c: StorageCall, node: string): string {
  const { state, params } = c;
  const vmid = Number(params.get('vmid'));
  const storage = params.get('storage') ?? '';
  c.requirePriv(`/vms/${vmid}`, 'VM.Backup');
  c.requirePriv(`/storage/${storage}`, 'Datastore.AllocateSpace');
  if (!needStorage(state, storage).content.includes('backup')) throw new ApiError(500, `storage '${storage}' does not support backups`);
  const vm = state.vms.get(vmid);
  if (!vm || vm.node !== node) throw new ApiError(500, `Configuration file 'nodes/${node}/qemu-server/${vmid}.conf' does not exist`);
  const isProtected = params.get('protected') === '1';
  if (isProtected && state.backups.filter((b) => b.vmid === vmid && b.protected).length >= MAX_PROTECTED) {
    throw new ApiError(400, `only ${MAX_PROTECTED} protected backups are allowed per guest`);
  }
  const stamp = new Date().toISOString().replace(/\D/g, '');
  const volid = `${storage}:backup/vzdump-qemu-${vmid}-${stamp}${state.backups.length}.vma.zst`;
  // vzdump writes the archive and its note first, and marks it as protected afterwards.
  const protectFails = c.unprotected(vmid);
  const save = () => {
    const config = { ...vm.config };
    delete config['lock'];
    state.backups.push({
      volid, storage, vmid, notes: params.get('notes-template') ?? '', size: 3 * 1024 ** 3, protected: isProtected && !protectFails, config,
      ...(vm.firewall ? { firewall: structuredClone(vm.firewall) } : {}),
    });
  };
  const waitMs = c.queuedMs(vmid);
  if (protectFails) {
    return c.startTask(node, 'vzdump', String(vmid), {
      durationMs: c.otherMs, fail: 'unable to set protected flag', onFail: save,
    });
  }
  if (waitMs === 0) return lockedTask({ ...c, vm, sub: '' }, 'vzdump', 'backup', save);
  // Waiting for the node-wide lock: the task runs, but the VM has no lock and there is no archive yet.
  const lock = setTimeout(() => (vm.lock ??= 'backup'), waitMs);
  const release = () => {
    clearTimeout(lock);
    if (vm.lock === 'backup') delete vm.lock;
  };
  return c.startTask(node, 'vzdump', String(vmid), {
    durationMs: waitMs + c.otherMs,
    onOk() {
      release();
      save();
    },
    onFail: release,
  });
}

function restore(c: StorageCall, node: string): string {
  const { state, params } = c;
  const vmid = Number(params.get('vmid'));
  const vm = state.vms.get(vmid);
  c.requirePriv(`/vms/${vmid}`, 'VM.Allocate');
  c.requirePriv(`/vms/${vmid}`, 'VM.Backup');
  c.requirePriv(`/storage/${params.get('storage')}`, 'Datastore.AllocateSpace');
  if (params.has('pool')) c.requirePriv(`/pool/${params.get('pool')}`, 'VM.Allocate');
  const found = state.backups.find((b) => b.volid === params.get('archive'));
  if (!found) throw new ApiError(500, 'unable to read the archive');
  if (!mayTouch(state, found)) throw new ApiError(403, `Permission check failed (${found.volid})`);
  if (!vm || vm.node !== node) throw new ApiError(501, 'the simulator only restores over an existing VM');
  if (params.get('force') !== '1') throw new ApiError(500, `unable to restore VM ${vmid} - already exists on node '${vm.node}'`);
  if (vm.status === 'running') throw new ApiError(500, `unable to restore VM ${vmid} - VM is running`);

  const before = vm.config;
  const busy = vm.lock !== undefined;
  const breaks = !busy && c.breaks(vmid);
  // While restoring, the VM has only a stand-in config: the console cannot recognise it then.
  if (!busy) {
    const standIn = { ...before };
    delete standIn['description'];
    vm.config = standIn;
  }
  const lost = () => {
    vm.config = Object.fromEntries(Object.entries(vm.config).filter(([k]) => !/^(scsi|virtio|sata|ide)\d+$/.test(k)));
  };
  const task = lockedTask(
    { ...c, vm, sub: '', startTask: (n, type, id, plan) => c.startTask(n, type, id, { ...plan, fail: plan.fail ?? (breaks ? 'restore failed: I/O error' : undefined) }) },
    'qmrestore',
    'create',
    () => {
      vm.config = { ...found.config };
      vm.firewall = found.firewall ? structuredClone(found.firewall) : undefined;
      vm.snapshots = [];
      delete vm.pending;
      setStatus(vm, 'stopped', 0);
    },
    () => (breaks ? lost() : (vm.config = before)),
  );
  return task;
}

/** undefined if the address is not about backups. */
export function backupRoute(c: StorageCall): unknown {
  const { state, method, path, params } = c;
  let m: RegExpExecArray | null;
  if (method === 'POST' && (m = /^\/nodes\/([^/]+)\/vzdump$/.exec(path))) {
    c.needNode(m[1] as string);
    return vzdump(c, m[1] as string);
  }
  if (method === 'POST' && (m = /^\/nodes\/([^/]+)\/qemu$/.exec(path))) {
    c.needNode(m[1] as string);
    return restore(c, m[1] as string);
  }
  if (!(m = /^\/nodes\/([^/]+)\/storage\/([^/]+)\/content(?:\/([^/]+))?$/.exec(path))) return undefined;
  const [, node = '', storage = '', encoded] = m;
  c.needNode(node);
  needStorage(state, storage);
  if (!['Datastore.Audit', 'Datastore.AllocateSpace'].some((priv) => hasPriv(state, `/storage/${storage}`, priv))) {
    throw new ApiError(403, `Permission check failed (/storage/${storage}, Datastore.Audit)`);
  }
  if (!encoded && method === 'GET') {
    // What the token may not touch is left out, not refused.
    return state.backups
      .filter((b) => b.storage === storage && (!params.has('vmid') || b.vmid === Number(params.get('vmid'))) && mayTouch(state, b))
      .map((b) => ({ volid: b.volid, notes: b.notes, size: b.size, vmid: b.vmid, content: 'backup', ...(b.protected ? { protected: 1 } : {}) }));
  }
  const volid = decodeURIComponent(encoded ?? '');
  const found = state.backups.find((b) => b.volid === volid && b.storage === storage);
  if (!found) throw new ApiError(500, `volume '${volid}' does not exist`);
  if (!mayTouch(state, found)) throw new ApiError(403, `Permission check failed (${volid})`);
  if (method === 'PUT') {
    if (params.has('protected')) found.protected = params.get('protected') === '1';
    if (params.has('notes')) found.notes = params.get('notes') as string;
    return null;
  }
  if (method === 'DELETE') {
    if (found.protected) throw new ApiError(500, `can't remove protected backup '${volid}'`);
    return c.startTask(node, 'imgdel', String(found.vmid), {
      durationMs: c.otherMs,
      onOk: () => (state.backups = state.backups.filter((b) => b !== found)),
    });
  }
  throw badParam('method', 'not implemented');
}
