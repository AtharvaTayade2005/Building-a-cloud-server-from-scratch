// The reply to a clone request was lost: did Proxmox start the copy or not? Asking again blindly could make
// two VMs, so look for evidence first (see the plan, C1: a VM being copied is invisible to the token).
import { getSetting, setSetting, type JobOptions, type JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import { assertManaged, GuardError } from '../proxmox/guard.js';
import { check, JobFailure, save, sleep, transientRead, type JobCtx } from './wait-task.js';

/** Clone tasks that already belong to some job are remembered, so no other job can adopt them. */
export const rememberCloneTask = (ctx: JobCtx, upid: string) => setSetting(ctx.db, `clone:${upid}`, '1');
const isTaken = (ctx: JobCtx, upid: string) =>
  getSetting(ctx.db, `clone:${upid}`) !== undefined || ctx.db.prepare('SELECT 1 FROM jobs WHERE upid = ?').get(upid) !== undefined;

/** True once the finished VM can be seen and recognised. */
export async function isFinishedClone(ctx: JobCtx, job: JobRow): Promise<boolean> {
  try {
    const vm = await assertManaged(ctx, job.vm_id);
    return !vm.lock;
  } catch (err) {
    if (err instanceof GuardError) return false;
    throw err;
  }
}

/** The number is taken by something the console cannot identify. An admin has to look. */
export class Unknown extends JobFailure {}
/** Certainly nothing was created. */
export class NeverStarted extends JobFailure {}

export async function reconcile(ctx: JobCtx, job: JobRow): Promise<void> {
  const release = await ctx.cloneLock();
  try {
    const { timing } = ctx.config;
    const baseline = new Set(JSON.parse(job.baseline_upids ?? '[]') as string[]);
    let waited = 0; // only time during which Proxmox answered counts
    for (;;) {
      check(ctx);
      const since = performance.now();
      let answered = true;
      try {
        if (await isFinishedClone(ctx, job)) return save(ctx, job, { step: 'configure', submitted_at: null });
        const fresh = (await ctx.client.listCloneTasks(job.node as string)).filter((t) => !baseline.has(t.upid) && !isTaken(ctx, t.upid));
        check(ctx);
        if (fresh.length === 1) {
          const upid = (fresh[0] as { upid: string }).upid;
          rememberCloneTask(ctx, upid);
          return save(ctx, job, { upid, step: 'clone_wait' });
        }
        if (fresh.length > 1) throw new Unknown('CLONE_UNKNOWN', 'Several unexplained copy tasks were found.');
        if (waited >= timing.reconcileWaitMs) {
          const free = await ctx.client.isVmidFree((getVm(ctx.db, job.vm_id) as VmRow).vmid);
          check(ctx);
          if (!free) throw new Unknown('CLONE_UNKNOWN', 'The VM number is taken, but no copy task can be found.');
          const options = JSON.parse(job.options) as JobOptions;
          if (options.resent) throw new NeverStarted('CLONE_FAILED', 'Proxmox did not receive the copy request.');
          // Send it once more with the same number; Proxmox refuses a number that already exists.
          return save(ctx, job, { step: 'clone', submitted_at: null, options: JSON.stringify({ ...options, resent: true }) });
        }
      } catch (err) {
        check(ctx);
        if (!transientRead(err)) throw err;
        answered = false;
      }
      await sleep(ctx, timing.taskPollMs);
      if (answered) waited += performance.now() - since;
    }
  } finally {
    release();
  }
}
