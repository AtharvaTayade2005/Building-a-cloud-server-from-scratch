// Launching VMs and asking for start, stop and delete. These only record the request (all synchronous, in
// one database transaction); the job runner does the slow work afterwards.
import { randomBytes } from 'node:crypto';
import type { Job, LaunchInput, Vm } from '../api-types.js';
import type { Context } from '../context.js';
import { addAudit } from '../db/audit.js';
import { countBackups } from '../db/backups.js';
import { activeJob, finishJob, getJob, getSetting, insertJob, latestJob, queuePosition, setSetting, type JobRow } from '../db/jobs.js';
import type { Database } from '../db/open.js';
import { findKey } from '../db/ssh-keys.js';
import { getTemplate } from '../db/templates.js';
import { getUser, type UserRow } from '../db/users.js';
import { getVm, insertVm, setVmState, vmidInUse, type VmRow } from '../db/vms.js';
import { AppError, messageFor, STEP_LABELS } from '../errors.js';
import { RateLimiter } from '../security/rate-limit.js';
import { seal } from '../security/secretbox.js';
import { SIZES } from '../sizes.js';
import { requireQuota } from './quota.js';

/** The next free VM number. Numbers rotate, so a freed one is reused as late as possible. */
export function pickVmid(ctx: Pick<Context, 'db' | 'config'>): number {
  const { db, config } = ctx;
  const { vmidMin, vmidMax } = config;
  const range = vmidMax - vmidMin + 1;
  const last = Number(getSetting(db, 'last_vmid') ?? vmidMin - 1);
  const first = last >= vmidMin && last <= vmidMax ? last + 1 - vmidMin : 0;
  for (let i = 0; i < range; i++) {
    const id = vmidMin + ((first + i) % range);
    if (!config.protectedVmids.has(id) && !vmidInUse(db, id)) {
      setSetting(db, 'last_vmid', String(id));
      return id;
    }
  }
  throw new AppError(409, 'NO_VMID_LEFT');
}

const errorInfo = (code: string | null, detail: string | null) =>
  code === null ? null : { code, message: messageFor(code), ...(detail ? { detail } : {}) };

const MAX_LOGIN_KEYS = 5;

/** The pasted keys and the chosen saved ones, one per line. */
function loginKeys(db: Database, userId: number, input: LaunchInput): string | undefined {
  const saved = (input.sshKeyIds ?? []).map((id) => {
    const key = findKey(db, userId, id);
    if (!key) throw new AppError(404, 'KEY_NOT_FOUND');
    return key.public_key;
  });
  const lines = [...new Set([...(input.sshKeys?.split('\n') ?? []), ...saved])];
  if (lines.length > MAX_LOGIN_KEYS) throw new AppError(400, 'INVALID_INPUT', undefined, `A VM can get at most ${MAX_LOGIN_KEYS} SSH keys.`);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

export class VmService {
  private readonly launches: RateLimiter;

  constructor(private readonly ctx: Context) {
    this.launches = new RateLimiter(10, 60 * 60_000, ctx.now);
  }

  private jobDto(j: JobRow): Job {
    return {
      kind: j.kind,
      status: j.status,
      step: j.step,
      stepLabel: STEP_LABELS[j.step],
      percent: j.percent,
      queuePosition: j.kind === 'create' && j.status === 'queued' ? queuePosition(this.ctx.db, j.id) : null,
      failedStep: j.failed_step,
      error: errorInfo(j.error_code, j.error_detail),
    };
  }

  dto(row: VmRow, viewer: UserRow): Vm {
    const { db } = this.ctx;
    let job = activeJob(db, row.id);
    if (!job) {
      const last = latestJob(db, row.id);
      if (last?.status === 'failed') job = last;
    }
    return {
      id: row.public_id,
      name: row.name,
      owner: getUser(db, row.owner_id)?.username ?? '?',
      isMine: row.owner_id === viewer.id,
      templateName: getTemplate(db, row.template_id)?.name ?? '?',
      size: row.size,
      cores: row.cores,
      memoryMb: row.memory_mb,
      diskGb: row.disk_gb,
      state: row.state,
      error: errorInfo(row.error_code, row.error_detail),
      createdAt: row.created_at,
      paused: row.paused === 1,
      startAtBoot: row.start_at_boot === 1,
      notes: row.notes,
      tags: JSON.parse(row.tags) as string[],
      job: job ? this.jobDto(job) : null,
      ...(viewer.role === 'admin' ? { proxmoxId: row.vmid } : {}),
    };
  }

  private audit(user: UserRow, action: string, vm: VmRow, address: string, detail?: string): void {
    addAudit(this.ctx.db, {
      at: this.ctx.now(), actorId: user.id, actorName: user.username, action, targetType: 'vm', targetId: vm.public_id,
      targetOwnerId: vm.owner_id, result: 'ok', address, detail: detail ? `${vm.name}: ${detail}` : vm.name,
    });
  }

  launch(user: UserRow, input: LaunchInput, address: string): VmRow {
    const { db, config, now } = this.ctx;
    const key = String(user.id);
    if (this.launches.isBlocked(key)) throw new AppError(429, 'TOO_MANY_ATTEMPTS');
    this.launches.hit(key);

    const publicId = randomBytes(9).toString('base64url');
    const secret = input.password === undefined ? null : seal(config.appSecret, input.password, publicId);
    const size = SIZES[input.size];
    const create = db.transaction((): VmRow => {
      const fresh = getUser(db, user.id);
      if (!fresh || fresh.disabled) throw new AppError(401, 'NOT_LOGGED_IN');
      const template = getTemplate(db, input.templateId);
      if (!template?.approved) throw new AppError(409, 'TEMPLATE_NOT_AVAILABLE');
      if (size.diskGb < template.min_disk_gb) throw new AppError(409, 'DISK_TOO_SMALL');
      const taken = db
        .prepare("SELECT 1 FROM vms WHERE owner_id = ? AND name = ? AND state NOT IN ('deleted','create_failed')")
        .get(fresh.id, input.name);
      if (taken) throw new AppError(409, 'NAME_TAKEN');
      const sshKeys = loginKeys(db, fresh.id, input);
      requireQuota(db, fresh, { vms: 1, cores: size.cores, memoryMb: size.memoryMb, diskGb: size.diskGb });
      const id = insertVm(db, {
        public_id: publicId, owner_id: fresh.id, vmid: pickVmid(this.ctx), name: input.name, template_id: template.id,
        size: input.size, cores: size.cores, memory_mb: size.memoryMb, disk_gb: size.diskGb, created_at: now(),
      });
      insertJob(db, {
        vmId: id, requestedBy: fresh.id, kind: 'create', step: 'queued', secret, now: now(),
        options: { ciUser: input.ciUser, sshKeys },
      });
      const vm = getVm(db, id) as VmRow;
      this.audit(fresh, 'vm.create', vm, address, 'requested');
      return vm;
    });
    const vm = create.immediate();
    this.ctx.wake();
    return vm;
  }

  private requireIdle(vm: VmRow): void {
    if (activeJob(this.ctx.db, vm.id)) throw new AppError(409, 'VM_BUSY');
  }

  private power(user: UserRow, vm: VmRow, kind: 'start' | 'stop', address: string, stopMode?: 'shutdown' | 'force'): JobRow {
    const { db, now } = this.ctx;
    const jobId = db
      .transaction(() => {
        const fresh = getVm(db, vm.id) as VmRow;
        this.requireIdle(fresh);
        if (fresh.state !== (kind === 'start' ? 'stopped' : 'running')) throw new AppError(409, 'WRONG_STATE');
        // A frozen guest cannot switch itself off.
        if (fresh.paused && stopMode === 'shutdown') throw new AppError(409, 'WRONG_STATE');
        setVmState(db, fresh.id, fresh.state, now(), null, fresh.paused === 1);
        const id = insertJob(db, { vmId: fresh.id, requestedBy: user.id, kind, step: kind, now: now(), options: { stopMode } });
        this.audit(user, `vm.${kind}`, fresh, address, stopMode === 'force' ? 'force' : undefined);
        return id;
      })
      .immediate();
    this.ctx.wake();
    return getJob(db, jobId) as JobRow;
  }

  requestStart(user: UserRow, vm: VmRow, address: string): JobRow {
    return this.power(user, vm, 'start', address);
  }

  requestStop(user: UserRow, vm: VmRow, mode: 'shutdown' | 'force', address: string): JobRow {
    return this.power(user, vm, 'stop', address, mode);
  }

  /** Returns null when nothing exists in Proxmox, so the VM is gone at once. */
  requestDelete(user: UserRow, vm: VmRow, address: string, leaveBackups = false): JobRow | null {
    const { db, now, hub } = this.ctx;
    const jobId = db
      .transaction(() => {
        const fresh = getVm(db, vm.id) as VmRow;
        const active = activeJob(db, fresh.id);
        if (active) {
          // A creation that has not begun can simply be cancelled. Anything running has to finish first.
          if (!(active.kind === 'create' && active.status === 'queued')) throw new AppError(409, 'VM_BUSY');
          finishJob(db, active.id, 'cancelled', now());
          setVmState(db, fresh.id, 'deleted', now());
          this.audit(user, 'vm.delete', fresh, address, 'cancelled before it was created');
          return null;
        }
        if (fresh.state === 'create_failed') {
          setVmState(db, fresh.id, 'deleted', now());
          this.audit(user, 'vm.delete', fresh, address, 'removed failed entry');
          return null;
        }
        if ((fresh.state === 'cleanup_failed' || fresh.state === 'delete_failed') && user.role !== 'admin') {
          throw new AppError(403, 'ADMIN_ONLY');
        }
        setVmState(db, fresh.id, 'deleting', now());
        // Its backups go first: the right to remove them disappears with the VM.
        const step = countBackups(db, fresh.id) > 0 && !leaveBackups ? 'delete_backups' : 'delete';
        const options = { previousState: fresh.state, ...(leaveBackups ? { leaveBackups } : {}) };
        const id = insertJob(db, { vmId: fresh.id, requestedBy: user.id, kind: 'delete', step, now: now(), options });
        this.audit(user, 'vm.delete', fresh, address, 'requested');
        return id;
      })
      .immediate();
    hub.closeByVm(vm.id);
    this.ctx.wake();
    return jobId === null ? null : (getJob(db, jobId) as JobRow);
  }
}
