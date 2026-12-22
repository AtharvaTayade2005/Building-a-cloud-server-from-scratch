// Test switches: make the fake cluster misbehave in the ways a real one can.
import { setStatus, type SimState, type SimVm } from './state.js';

export const INJECT_KINDS = [
  'clone_fail_clean', 'clone_partial', 'clone_partial_managed', 'storage_lock_timeout',
  'clone_reply_lost_started', 'clone_reply_lost_not_started', 'configure_fail', 'resize_fail', 'start_fail',
  'shutdown_timeout', 'delete_fail', 'node_offline', 'api_down', 'slow', 'hold', 'add_net_after_clone',
  'reply_lost', 'task_fail', 'restore_breaks_vm', 'delete_pending', 'backup_queued',
  'snapshot_half', 'snapshot_delete_half', 'protect_fail',
] as const;
export type InjectKind = (typeof INJECT_KINDS)[number];

export interface Injection {
  kind: InjectKind;
  /** How many matching requests are affected (default 1). Ignored when `ms` sets a time window. */
  times?: number;
  vmid?: number;
  /**
   * For node_offline and api_down: how long it lasts. For slow and hold: the delay. delete_pending: how long freeing
   * the volume takes (without it Proxmox refuses). backup_queued: how long vzdump waits for the node's lock.
   */
  ms?: number;
  /** node_offline: which node (default all). */
  node?: string;
  /** slow, hold and reply_lost: only requests whose path contains this text. task_fail: the task type. */
  match?: string;
  /** slow, hold: only requests made this way, e.g. PUT. */
  method?: string;
}

interface Active extends Injection {
  left: number;
  until?: number;
}

export class Injections {
  private list: Active[] = [];

  add(i: Injection): void {
    // For outages `ms` is a time window; without it (or for other kinds) `times` counts down.
    const outage = i.kind === 'node_offline' || i.kind === 'api_down';
    const until = outage && i.ms !== undefined ? Date.now() + i.ms : undefined;
    const left = until !== undefined ? Infinity : (i.times ?? (outage ? Infinity : 1));
    this.list.push({ ...i, left, until });
  }

  /** Returns the matching injection and uses up one of its `times`. */
  take(kind: InjectKind, match: { vmid?: number; node?: string; path?: string; method?: string } = {}): Injection | undefined {
    const now = Date.now();
    this.list = this.list.filter((a) => a.left > 0 && (a.until === undefined || a.until > now));
    const found = this.list.find(
      (a) =>
        a.kind === kind &&
        (a.vmid === undefined || a.vmid === match.vmid) &&
        (a.node === undefined || a.node === match.node) &&
        (a.match === undefined || (match.path?.includes(a.match) ?? false)) &&
        (a.method === undefined || a.method === match.method),
    );
    if (found) found.left -= 1;
    return found;
  }

  /** Whether a server named in a running node_offline injection is down. Uses up none of its `times`. */
  isDown(node: string): boolean {
    return this.list.some((a) => a.kind === 'node_offline' && a.node === node && a.left > 0 && (a.until === undefined || a.until > Date.now()));
  }

  clear(): void {
    this.list = [];
  }
}

export interface VmPatch {
  /** Config keys to set; a null value removes the key. */
  config?: Record<string, string | number | null>;
  status?: 'running' | 'stopped';
  pool?: string | null;
  lock?: string | null;
  remove?: boolean;
  /** Changes waiting for the next start; null drops them all. */
  pending?: Record<string, string | number> | null;
  paused?: boolean;
  agent?: SimVm['agent'];
}

export interface SimControl {
  inject(i: Injection): void;
  reset(): void;
  migrate(vmid: number, node: string): void;
  /** Changes a VM behind the console's back. A missing VM is created outside every pool. */
  patch(vmid: number, p: VmPatch): void;
  /** Replaces the token's rights on one path; null removes them. */
  setAcl(path: string, privs: string[] | null, propagate?: boolean): void;
}

export function createControl(state: SimState, injections: Injections, statusLagMs: number, fresh: () => SimState, onReset: () => void, onChange: (vm: SimVm) => void): SimControl {
  return {
    inject: (i) => injections.add(i),
    reset() {
      onReset();
      injections.clear();
      Object.assign(state, fresh());
    },
    setAcl(path, privs, propagate = true) {
      if (privs === null) state.acl.delete(path);
      else state.acl.set(path, { privs: [...privs], propagate });
    },
    migrate(vmid, node) {
      const vm = state.vms.get(vmid);
      if (vm && state.nodes.has(node)) vm.node = node;
    },
    patch(vmid, p) {
      if (p.remove) {
        const gone = state.vms.get(vmid);
        state.vms.delete(vmid);
        if (gone) onChange({ ...gone, status: 'stopped' });
        return;
      }
      let vm = state.vms.get(vmid);
      if (!vm) {
        vm = { vmid, node: 'pve1', status: 'stopped', template: false, config: { name: `vm${vmid}`, memory: 1024 } };
        state.vms.set(vmid, vm);
      }
      for (const [k, v] of Object.entries(p.config ?? {})) {
        if (v === null) delete vm.config[k];
        else vm.config[k] = v;
      }
      if (p.status) setStatus(vm, p.status, statusLagMs);
      if (p.paused !== undefined) vm.paused = p.paused;
      if (p.agent) vm.agent = p.agent;
      if (p.pending === null) delete vm.pending;
      else if (p.pending) vm.pending = { ...vm.pending, ...p.pending };
      if (p.pool === null) delete vm.pool;
      else if (p.pool) vm.pool = p.pool;
      if (p.lock === null) delete vm.lock;
      else if (p.lock) vm.lock = p.lock;
      onChange(vm);
    },
  };
}
