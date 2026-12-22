// Requests for everything that can be done with an existing VM, beyond start, stop and delete. Like VmService
// this only records the request, in one transaction; the job runner does the work.
import type { JobKind, SizeId } from '../api-types.js';
import type { Context } from '../context.js';
import { addAudit } from '../db/audit.js';
import { activeJob, getJob, insertJob, type JobOptions, type JobRow } from '../db/jobs.js';
import { getUser, type UserRow } from '../db/users.js';
import { getVm, setVmState, type VmRow } from '../db/vms.js';
import { AppError, type JobStep } from '../errors.js';
import { SIZES } from '../sizes.js';
import { requireQuota } from './quota.js';

interface Submission {
  kind: JobKind;
  step: JobStep;
  /** Is the VM in a state that allows this? */
  allowed: (vm: VmRow) => boolean;
  /** Takes what is needed out of the owner's limit before the job starts, so two requests cannot both have it. */
  reserve?: (vm: VmRow, owner: UserRow) => void;
  options?: JobOptions;
}

const awake = (vm: VmRow) => vm.state === 'running' && !vm.paused;
const POWER_ALLOWED = {
  reboot: awake,
  reset: awake,
  pause: awake,
  resume: (vm: VmRow) => vm.state === 'running' && vm.paused === 1,
};

export class VmActions {
  constructor(private readonly ctx: Context) {}

  private audit(user: UserRow, action: string, vm: VmRow, address: string, detail?: string): void {
    addAudit(this.ctx.db, {
      at: this.ctx.now(), actorId: user.id, actorName: user.username, action, targetType: 'vm', targetId: vm.public_id,
      targetOwnerId: vm.owner_id, result: 'ok', address, detail: detail ? `${vm.name}: ${detail}` : vm.name,
    });
  }

  private submit(user: UserRow, vm: VmRow, address: string, s: Submission): JobRow {
    const { db, now } = this.ctx;
    const jobId = db
      .transaction(() => {
        const fresh = getVm(db, vm.id) as VmRow;
        if (activeJob(db, fresh.id)) throw new AppError(409, 'VM_BUSY');
        if (!s.allowed(fresh)) throw new AppError(409, 'WRONG_STATE');
        // Always the owner's limits, also when an admin acts.
        s.reserve?.(fresh, getUser(db, fresh.owner_id) as UserRow);
        setVmState(db, fresh.id, fresh.state, now(), null, fresh.paused === 1);
        const id = insertJob(db, { vmId: fresh.id, requestedBy: user.id, kind: s.kind, step: s.step, now: now(), options: s.options });
        this.audit(user, `vm.${s.kind}`, fresh, address, 'requested');
        return id;
      })
      .immediate();
    this.ctx.wake();
    return getJob(db, jobId) as JobRow;
  }

  power(user: UserRow, vm: VmRow, kind: 'reboot' | 'reset' | 'pause' | 'resume', address: string): JobRow {
    return this.submit(user, vm, address, { kind, step: kind, allowed: POWER_ALLOWED[kind] });
  }

  changeSize(user: UserRow, vm: VmRow, size: SizeId, address: string): JobRow {
    const wanted = SIZES[size];
    return this.submit(user, vm, address, {
      kind: 'change_size',
      step: 'apply_config',
      allowed: (v) => v.state === 'stopped',
      options: { size },
      // The larger of old and new is held until Proxmox says what the VM really has.
      reserve: (v, owner) => {
        const cores = Math.max(v.cores, wanted.cores);
        const memoryMb = Math.max(v.memory_mb, wanted.memoryMb);
        requireQuota(this.ctx.db, owner, { cores: cores - v.cores, memoryMb: memoryMb - v.memory_mb });
        this.ctx.db.prepare('UPDATE vms SET cores = ?, memory_mb = ? WHERE id = ?').run(cores, memoryMb, v.id);
      },
    });
  }

  setStartAtBoot(user: UserRow, vm: VmRow, enabled: boolean, address: string): JobRow {
    return this.submit(user, vm, address, {
      kind: 'start_at_boot',
      step: 'apply_config',
      allowed: (v) => v.state === 'stopped' || awake(v),
      options: { onboot: enabled },
    });
  }

  /** Notes and tags are stored here only, so nothing typed into them can touch the marker in Proxmox. */
  setNotes(user: UserRow, vm: VmRow, change: { notes?: string; tags?: string[] }, address: string): VmRow {
    const { db } = this.ctx;
    db.transaction(() => {
      const fresh = getVm(db, vm.id) as VmRow;
      const tags = change.tags === undefined ? fresh.tags : JSON.stringify([...new Set(change.tags)]);
      db.prepare('UPDATE vms SET notes = ?, tags = ? WHERE id = ?').run(change.notes ?? fresh.notes, tags, fresh.id);
      this.audit(user, 'vm.notes', fresh, address);
    }).immediate();
    return getVm(db, vm.id) as VmRow;
  }
}
