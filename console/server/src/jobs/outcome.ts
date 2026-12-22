// Writing down how a job ended: the job, the VM's state and the activity log, in one transaction.
import type { AuditResult, VmState } from '../api-types.js';
import { addAudit } from '../db/audit.js';
import { finishJob, type JobRow } from '../db/jobs.js';
import { getUser } from '../db/users.js';
import { getVm, setVmState } from '../db/vms.js';
import { check, Superseded, type JobCtx } from './wait-task.js';

export interface Outcome {
  state: VmState;
  /** Shown on the VM. */
  vmError?: { code: string; detail?: string | null };
  /** Saved on the job; omit for success. */
  jobError?: { code: string; detail: string | null };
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
    setVmState(db, vm.id, outcome.state, now(), outcome.vmError ? { code: outcome.vmError.code, detail: outcome.vmError.detail ?? undefined } : null);
    const actor = getUser(db, job.requested_by);
    const result: AuditResult = failed ? 'failed' : 'ok';
    addAudit(db, {
      at: now(), actorId: actor?.id, actorName: actor?.username, action: `vm.${job.kind}`, targetType: 'vm',
      targetId: vm.public_id, targetOwnerId: vm.owner_id, result,
      detail: failed ? `${vm.name}: ${outcome.jobError!.code}` : `${vm.name}: done`,
    });
  }).immediate();
}
