// Delete: stop if running, destroy, and only report success once Proxmox says the number is free again.
import type { JobOptions, JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import type { ErrorCode } from '../errors.js';
import { PveUnreachable } from '../proxmox/client.js';
import { listBackupRows } from '../db/backups.js';
import { noteLeftBehind, removeBackupsOf } from './backups.js';
import { finish } from './outcome.js';
import { guard, realStatus } from './power.js';
import { describeError, JobFailure, MINUTE, retry, save, sleep, Stopped, Superseded, waitTask, type JobCtx } from './wait-task.js';

/**
 * Removes a VM the console made. Also used to clean up after a failed creation.
 * Every turn of the loop checks everything again, so it can be repeated after a crash or a lost reply.
 */
export async function removeVm(ctx: JobCtx, job: JobRow, failure: ErrorCode): Promise<void> {
  const deadline = ctx.now() + 30 * MINUTE;
  const vmid = (getVm(ctx.db, job.vm_id) as VmRow).vmid;
  const isGone = () => retry(ctx, deadline, () => ctx.client.isVmidFree(vmid));
  for (let actions = 0; actions < 5; ) {
    if (job.upid) {
      const result = await waitTask(ctx, job.upid, deadline);
      save(ctx, job, { upid: null, submitted_at: null });
      if (!result?.ok && !(await isGone())) throw new JobFailure(failure, result?.exit ?? 'Proxmox did not finish in time.');
    }
    if (await isGone()) return;
    const vm = await guard(ctx, job, deadline);
    save(ctx, job, { submitted_at: ctx.now() });
    try {
      const upid = vm.status === 'running' ? await ctx.client.stop(vm) : await ctx.client.destroy(vm);
      save(ctx, job, { upid, node: vm.node });
      actions += 1;
    } catch (err) {
      if (!(err instanceof PveUnreachable) || ctx.now() >= deadline) throw err;
      await sleep(ctx, ctx.config.timing.taskPollMs);
    }
  }
  throw new JobFailure(failure, 'The VM is still there after several attempts.');
}

export async function advanceDelete(ctx: JobCtx, job: JobRow): Promise<void> {
  ctx.hub.closeByVm(job.vm_id);
  const previous = (JSON.parse(job.options) as JobOptions).previousState ?? 'delete_failed';
  const usable = previous === 'running' || previous === 'stopped';
  if (job.step === 'delete_backups') {
    try {
      await removeBackupsOf(ctx, job);
    } catch (err) {
      if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
      // The VM itself has not been touched, so it goes back to what it was.
      const error = describeError(ctx, err, 'DELETE_FAILED');
      const now = usable ? await realStatus(ctx, job, previous) : { state: previous };
      finish(ctx, job, { ...now, vmError: error, jobError: error });
      return;
    }
    // Saved with the count of sends cleared, for the next step's own requests.
    save(ctx, job, {
      step: 'delete', upid: null, submitted_at: null,
      options: JSON.stringify({ ...(JSON.parse(job.options) as JobOptions), sends: undefined }),
    });
  }
  try {
    await removeVm(ctx, job, 'DELETE_FAILED');
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'DELETE_FAILED');
    // A lock (usually the nightly backup) means nothing was removed: give the VM back, so its owner can
    // simply press Delete again later. It keeps counting towards the limit. But a VM that was already broken
    // must stay marked as broken, or its owner could start a half-made VM.
    const locked = error.code === 'VM_LOCKED';
    const now = locked && usable ? await realStatus(ctx, job, 'stopped') : { state: locked ? previous : ('delete_failed' as const) };
    finish(ctx, job, { ...now, vmError: error, jobError: error });
    return;
  }
  // Read before the VM's rows go, and written down only once the VM is really gone.
  const vm = getVm(ctx.db, job.vm_id) as VmRow;
  const left = (JSON.parse(job.options) as JobOptions).leaveBackups ? listBackupRows(ctx.db, vm.id) : [];
  finish(ctx, job, { state: 'deleted', also: (db) => noteLeftBehind(ctx, db, vm, left) });
}
