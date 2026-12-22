// Writing down how a job ended: the job, the VM's state and the activity log, in one transaction.
import type { AuditResult, VmState } from '../api-types.js';
import { addAudit } from '../db/audit.js';
import { finishJob, type JobRow } from '../db/jobs.js';
import type { Database } from '../db/open.js';
import { getUser } from '../db/users.js';
import { getVm, setVmState, type VmRow } from '../db/vms.js';
import { check, Superseded, type JobCtx } from './wait-task.js';

export type VmPatch = Partial<Pick<VmRow, 'cores' | 'memory_mb' | 'disk_gb' | 'size' | 'start_at_boot'>>;

export interface Outcome {
  state: VmState;
  /** Shown on the VM. */
  vmError?: { code: string; detail?: string | null };
  /** Saved on the job; omit for success. */
  jobError?: { code: string; detail: string | null };
  paused?: boolean;
  /** What the VM really has now, as read from Proxmox. */
  vmPatch?: VmPatch;
  /** More rows to change in the same transaction. */
  also?: (db: Database) => void;
}

export function finish(ctx: JobCtx, job: JobRow, outcome: Outcome): void {
  check(ctx);
  const { db, now } = ctx;
  db.transaction(() => {
    const current = db.prepare('SELECT status, step FROM jobs WHERE id = ?').get(job.id) as { status: string; step: string };
    if (current.status !== 'running' || current.step !== job.step) throw new Superseded();
    const failed = outcome.jobError !== undefined;
    if (failed) {
      db.prepare('UPDATE jobs SET failed_step = coalesce(failed_step, step), error_code = ?, error_detail = ? WHERE id = ?').run(
        outcome.jobError!.code, outcome.jobError!.detail, job.id,
      );
    }
    finishJob(db, job.id, failed ? 'failed' : 'succeeded', now());
    const vm = getVm(db, job.vm_id)!;
    const error = outcome.vmError ? { code: outcome.vmError.code, detail: outcome.vmError.detail ?? undefined } : null;
    setVmState(db, vm.id, outcome.state, now(), error, outcome.paused);
    const changes = Object.entries(outcome.vmPatch ?? {});
    if (changes.length > 0) {
      db.prepare(`UPDATE vms SET ${changes.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...changes.map(([, v]) => v), vm.id);
    }
    outcome.also?.(db);
    const actor = getUser(db, job.requested_by);
    const result: AuditResult = failed ? 'failed' : 'ok';
    addAudit(db, {
      at: now(), actorId: actor?.id, actorName: actor?.username, action: `vm.${job.kind}`, targetType: 'vm',
      targetId: vm.public_id, targetOwnerId: vm.owner_id, result,
      detail: failed ? `${vm.name}: ${outcome.jobError!.code}` : `${vm.name}: done`,
    });
  }).immediate();
}
