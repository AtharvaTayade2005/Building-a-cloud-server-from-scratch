// Requests for everything that can be done with an existing VM, beyond start, stop and delete. Like VmService
// this only records the request, in one transaction; the job runner does the work.
import { randomBytes } from 'node:crypto';
import type { JobKind, SizeId } from '../api-types.js';
import type { Context } from '../context.js';
import { addAudit } from '../db/audit.js';
import { countBackups, findBackup, insertBackup, setBackupState, type BackupRow } from '../db/backups.js';
import { activeJob, getJob, insertJob, type JobOptions, type JobRow } from '../db/jobs.js';
import { countSnapshots, findSnapshot, insertSnapshot, setSnapshotState, type SnapshotRow } from '../db/snapshots.js';
import { getUser, type UserRow } from '../db/users.js';
import { getVm, setVmState, type VmRow } from '../db/vms.js';
import { AppError, type JobStep } from '../errors.js';
import { bothViews } from '../jobs/config.js';
import { extraDisks, MAX_EXTRA_DISKS, merged } from '../jobs/disks.js';
import type { SecurityGroup } from '../jobs/firewall.js';
import { attachedDisks } from '../proxmox/parse.js';
import type { VmConfig } from '../proxmox/types.js';
import type { ManagedVm } from '../proxmox/guard.js';
import { RateLimiter } from '../security/rate-limit.js';
import { SIZES } from '../sizes.js';
import { requireQuota } from './quota.js';
import { managed } from './vm-live.js';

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
const stopped = (vm: VmRow) => vm.state === 'stopped';
/** Running (and not paused) or stopped. */
const settled = (vm: VmRow) => stopped(vm) || awake(vm);
const HEAVY_PER_HOUR = 30;
const MAX_BACKUPS_PER_VM = 5;
const newId = () => randomBytes(9).toString('base64url');
const POWER_ALLOWED = {
  reboot: awake,
  reset: awake,
  pause: awake,
  resume: (vm: VmRow) => vm.state === 'running' && vm.paused === 1,
};

export class VmActions {
  /** Snapshots, backups and going back to them cost the shared storage a lot, so each person gets a number per hour. */
  private readonly heavy: RateLimiter;

  constructor(private readonly ctx: Context) {
    this.heavy = new RateLimiter(HEAVY_PER_HOUR, 60 * 60_000, ctx.now);
  }

  private submitHeavy(user: UserRow, vm: VmRow, address: string, s: Submission): JobRow {
    if (this.heavy.isBlocked(String(user.id))) throw new AppError(429, 'TOO_MANY_ATTEMPTS');
    const job = this.submit(user, vm, address, s);
    this.heavy.hit(String(user.id));
    return job;
  }

  /** The same first checks as submit(), before Proxmox is asked about a VM that may not even exist yet. */
  private async readyVm(vm: VmRow, allowed: Submission['allowed']): Promise<ManagedVm> {
    const fresh = getVm(this.ctx.db, vm.id) as VmRow;
    if (activeJob(this.ctx.db, fresh.id)) throw new AppError(409, 'VM_BUSY');
    if (!allowed(fresh)) throw new AppError(409, 'WRONG_STATE');
    return managed(this.ctx, fresh);
  }

  private async liveConfig(vm: VmRow, allowed: Submission['allowed']): Promise<VmConfig> {
    const real = await this.readyVm(vm, allowed);
    return this.ctx.client.getConfig(real.node, real.vmid, true);
  }

  /** Both views, so a disk whose removal did not finish is still there, and its slot still taken. */
  private async liveDisks(vm: VmRow, allowed: Submission['allowed']): Promise<VmConfig> {
    return merged(await bothViews(this.ctx, await this.readyVm(vm, allowed)));
  }

  private requireNoSnapshots(vm: VmRow): void {
    if (countSnapshots(this.ctx.db, vm.id) > 0) throw new AppError(409, 'HAS_SNAPSHOTS');
  }

  /** The disk figure is raised before the job starts; the job writes the real one when it ends. */
  private reserveDisk(vm: VmRow, owner: UserRow, moreGb: number): void {
    requireQuota(this.ctx.db, owner, { diskGb: moreGb });
    this.ctx.db.prepare('UPDATE vms SET disk_gb = disk_gb + ? WHERE id = ?').run(Math.max(0, moreGb), vm.id);
  }

  async addDisk(user: UserRow, vm: VmRow, sizeGb: number, address: string): Promise<JobRow> {
    const config = await this.liveDisks(vm, settled);
    return this.submit(user, vm, address, {
      kind: 'disk_add', step: 'disk', allowed: settled, options: { sizeGb },
      reserve: (v, owner) => {
        this.requireNoSnapshots(v);
        if (extraDisks(config).length >= MAX_EXTRA_DISKS) throw new AppError(409, 'TOO_MANY_DISKS');
        this.reserveDisk(v, owner, sizeGb);
      },
    });
  }

  async growDisk(user: UserRow, vm: VmRow, disk: string, sizeGb: number, address: string): Promise<JobRow> {
    const config = await this.liveConfig(vm, settled);
    const current = attachedDisks(config).find((d) => d.name === disk);
    if (!current) throw new AppError(404, 'DISK_NOT_FOUND');
    if (sizeGb <= current.sizeGb) {
      throw new AppError(400, 'INVALID_INPUT', undefined, `A disk can only grow. It has ${current.sizeGb} GB now.`);
    }
    return this.submit(user, vm, address, {
      kind: 'disk_grow', step: 'disk', allowed: settled, options: { disk, sizeGb },
      reserve: (v, owner) => this.reserveDisk(v, owner, Math.ceil(sizeGb - current.sizeGb)),
    });
  }

  async removeDisk(user: UserRow, vm: VmRow, disk: string, address: string): Promise<JobRow> {
    const config = await this.liveDisks(vm, stopped);
    if (!attachedDisks(config).some((d) => d.name === disk)) throw new AppError(404, 'DISK_NOT_FOUND');
    if (!extraDisks(config).some((d) => d.name === disk)) throw new AppError(409, 'BOOT_DISK');
    return this.submit(user, vm, address, {
      kind: 'disk_remove', step: 'disk', allowed: stopped, options: { disk },
      // Nothing is released here: only once Proxmox shows the volume is gone.
      reserve: (v) => this.requireNoSnapshots(v),
    });
  }

  createSnapshot(user: UserRow, vm: VmRow, label: string, address: string): JobRow {
    const itemId = newId();
    return this.submitHeavy(user, vm, address, {
      kind: 'snapshot_create', step: 'snapshot', allowed: settled, options: { itemId },
      reserve: (v, owner) => {
        requireQuota(this.ctx.db, owner, { snapshots: 1 });
        insertSnapshot(this.ctx.db, {
          public_id: itemId, vm_id: v.id, pve_name: `c${randomBytes(8).toString('hex')}`, label, disk_gb: v.disk_gb,
          created_at: this.ctx.now(),
        });
      },
    });
  }

  private snapshot(vm: VmRow, itemId: string): SnapshotRow {
    const row = findSnapshot(this.ctx.db, itemId, vm.id);
    if (!row) throw new AppError(404, 'SNAPSHOT_NOT_FOUND');
    return row;
  }

  deleteSnapshot(user: UserRow, vm: VmRow, itemId: string, address: string): JobRow {
    return this.submit(user, vm, address, {
      kind: 'snapshot_delete', step: 'snapshot', allowed: settled, options: { itemId },
      reserve: (v) => setSnapshotState(this.ctx.db, this.snapshot(v, itemId).id, 'working'),
    });
  }

  rollback(user: UserRow, vm: VmRow, itemId: string, address: string): JobRow {
    this.snapshot(vm, itemId);
    return this.submitHeavy(user, vm, address, {
      kind: 'rollback', step: 'rollback', allowed: stopped, options: { itemId },
      reserve: (v, owner) => {
        const item = this.snapshot(v, itemId);
        if (item.state !== 'ready') throw new AppError(409, 'WRONG_STATE');
        // The disks may be larger again afterwards.
        this.reserveDisk(v, owner, item.disk_gb - v.disk_gb);
      },
    });
  }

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
      allowed: settled,
      options: { onboot: enabled },
    });
  }

  async createBackup(user: UserRow, vm: VmRow, label: string, address: string): Promise<JobRow> {
    const storage = this.ctx.config.pveBackupStorage;
    if (!storage) throw new AppError(409, 'BACKUPS_OFF');
    const disks = attachedDisks(await this.liveConfig(vm, settled)).map((d) => d.name);
    const itemId = newId();
    return this.submitHeavy(user, vm, address, {
      kind: 'backup_create', step: 'backup', allowed: settled, options: { itemId },
      reserve: (v, owner) => {
        requireQuota(this.ctx.db, owner, { backups: 1 });
        if (countBackups(this.ctx.db, v.id) >= MAX_BACKUPS_PER_VM) {
          throw new AppError(409, 'QUOTA_EXCEEDED', undefined, `A VM can have at most ${MAX_BACKUPS_PER_VM} backups.`);
        }
        insertBackup(this.ctx.db, {
          public_id: itemId, vm_id: v.id, storage, label, disk_gb: v.disk_gb, disks: JSON.stringify(disks), created_at: this.ctx.now(),
        });
      },
    });
  }

  private backup(vm: VmRow, itemId: string): BackupRow {
    const row = findBackup(this.ctx.db, itemId, vm.id);
    if (!row) throw new AppError(404, 'BACKUP_NOT_FOUND');
    return row;
  }

  deleteBackup(user: UserRow, vm: VmRow, itemId: string, address: string): JobRow {
    return this.submit(user, vm, address, {
      kind: 'backup_delete', step: 'backup', allowed: settled, options: { itemId },
      reserve: (v) => setBackupState(this.ctx.db, this.backup(v, itemId).id, 'working'),
    });
  }

  async restore(user: UserRow, vm: VmRow, itemId: string, address: string): Promise<JobRow> {
    this.backup(vm, itemId);
    const current = attachedDisks(await this.liveConfig(vm, stopped)).map((d) => d.name);
    return this.submitHeavy(user, vm, address, {
      kind: 'restore', step: 'restore', allowed: stopped, options: { itemId },
      reserve: (v, owner) => {
        const item = this.backup(v, itemId);
        if (item.state !== 'ready') throw new AppError(409, 'WRONG_STATE');
        this.requireNoSnapshots(v);
        const saved = new Set(JSON.parse(item.disks) as string[]);
        if (!current.every((disk) => saved.has(disk))) throw new AppError(409, 'DISKS_CHANGED');
        // The disks may be larger, or more, again afterwards.
        this.reserveDisk(v, owner, item.disk_gb - v.disk_gb);
      },
    });
  }

  /** Saves what is wanted in the same transaction as the job; the job makes Proxmox match. */
  setFirewall(user: UserRow, vm: VmRow, group: SecurityGroup, address: string): JobRow {
    return this.submit(user, vm, address, {
      kind: 'firewall', step: 'firewall', allowed: settled,
      reserve: (v) => void this.ctx.db.prepare('UPDATE vms SET firewall = ? WHERE id = ?').run(JSON.stringify(group), v.id),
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
