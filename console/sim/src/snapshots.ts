// Snapshot calls, with Proxmox's checks. A rollback keeps the current description and "unused" lines; all other
// settings come from the snapshot, and a disk the snapshot lacks becomes "unused".
import { detach, volumeOf } from './disks.js';
import { ApiError, badParam } from './errors.js';
import { hasPriv } from './acl.js';
import { setStatus, type SimState, type SimVm } from './state.js';
import type { TaskPlan } from './tasks.js';

export interface VmCall {
  state: SimState;
  vm: SimVm;
  method: string;
  /** The path below /nodes/{n}/qemu/{vmid}. */
  sub: string;
  params: Map<string, string>;
  requirePriv: (path: string, priv: string) => void;
  startTask: (node: string, type: string, id: string, plan: TaskPlan) => string;
  otherMs: number;
  vmChanged: (vm: SimVm) => void;
}

/** Work that holds the VM's lock while it runs. A lock someone else holds is noticed by the task itself. */
export function lockedTask(c: VmCall, type: string, lock: string, apply: () => void, onFail?: () => void): string {
  const { vm } = c;
  const busy = vm.lock ? `VM is locked (${vm.lock})` : undefined;
  if (!busy) vm.lock = lock;
  const release = () => {
    if (!busy) delete vm.lock;
  };
  return c.startTask(vm.node, type, String(vm.vmid), {
    durationMs: c.otherMs,
    fail: busy,
    onOk() {
      release();
      apply();
    },
    onFail() {
      release();
      if (!busy) onFail?.();
    },
  });
}

function rollback(vm: SimVm, saved: Record<string, string | number>): void {
  const now = vm.config;
  const next: Record<string, string | number> = { ...saved };
  delete next['description'];
  if (now['description'] !== undefined) next['description'] = now['description'];
  for (const [key, value] of Object.entries(now)) if (key.startsWith('unused')) next[key] = value;
  const kept = new Set(Object.values(next).map(volumeOf));
  for (const [key, value] of Object.entries(now)) {
    if (/^(scsi|virtio|sata)\d+$/.test(key) && !kept.has(volumeOf(value))) detach(next, volumeOf(value));
  }
  vm.config = next;
  delete vm.pending;
}

/** undefined if the address is not about snapshots. */
export function snapshotRoute(c: VmCall): unknown {
  const m = /^\/snapshot(?:\/([A-Za-z0-9_-]+)(\/rollback)?)?$/.exec(c.sub);
  if (!m) return undefined;
  const { vm, method, params } = c;
  const [, name, roll] = m;
  const path = `/vms/${vm.vmid}`;
  const list = (vm.snapshots ??= []);
  const find = () => {
    const found = list.find((s) => s.name === name);
    if (!found) throw new ApiError(500, `snapshot '${name}' does not exist`);
    return found;
  };

  if (!name && method === 'GET') {
    return [...list.map((s) => ({ name: s.name, snaptime: s.time })), { name: 'current', description: 'You are here!' }];
  }
  if (!name && method === 'POST') {
    c.requirePriv(path, 'VM.Snapshot');
    const wanted = params.get('snapname') ?? '';
    if (!/^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(wanted)) throw badParam('snapname', 'invalid format');
    if (list.some((s) => s.name === wanted)) throw new ApiError(500, `snapshot name '${wanted}' already used`);
    return lockedTask(c, 'qmsnapshot', 'snapshot', () => {
      const config = { ...vm.config };
      delete config['lock'];
      (vm.snapshots ??= []).push({ name: wanted, config, time: Math.floor(Date.now() / 1000) });
    });
  }
  if (name && !roll && method === 'DELETE') {
    c.requirePriv(path, 'VM.Snapshot');
    find();
    return lockedTask(c, 'qmdelsnapshot', 'snapshot-delete', () => (vm.snapshots = (vm.snapshots ?? []).filter((s) => s.name !== name)));
  }
  if (name && roll && method === 'POST') {
    if (!hasPriv(c.state, path, 'VM.Snapshot.Rollback')) c.requirePriv(path, 'VM.Snapshot');
    const start = params.get('start') === '1';
    if (vm.status === 'running' || start) c.requirePriv(path, 'VM.PowerMgmt');
    const saved = find();
    return lockedTask(c, 'qmrollback', 'rollback', () => {
      rollback(vm, saved.config);
      setStatus(vm, start ? 'running' : 'stopped', 0);
      c.vmChanged(vm);
    });
  }
  throw new ApiError(501, `Method '${method} ${c.sub}' not implemented`);
}
