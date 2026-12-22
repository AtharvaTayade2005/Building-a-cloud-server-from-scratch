// Taking and removing snapshots, and rolling a VM's disks back to one.
import type { JobOptions, JobRow } from '../db/jobs.js';
import { deleteSnapshotRow, findSnapshot, setSnapshotState, type SnapshotRow } from '../db/snapshots.js';
import { normalise, syncAfterFailure, syncFromConfig } from './config.js';
import { finish } from './outcome.js';
import { guard, realStatus } from './power.js';
import { getVm, type VmRow } from '../db/vms.js';
import { runTask, TaskStillRunning, type TaskSpec } from './run-task.js';
import {
  describeError, JobFailure, MINUTE, retry, save, Stopped, Superseded, type JobCtx,
} from './wait-task.js';

function snapshotOf(ctx: JobCtx, job: JobRow): SnapshotRow {
  const row = findSnapshot(ctx.db, (JSON.parse(job.options) as JobOptions).itemId as string, job.vm_id);
  if (!row) throw new JobFailure('SNAPSHOT_NOT_FOUND');
  return row;
}

/** null if Proxmox cannot be asked. */
async function isListed(ctx: JobCtx, job: JobRow, name: string): Promise<boolean | null> {
  try {
    const deadline = ctx.now() + MINUTE;
    const vm = await guard(ctx, job, deadline);
    return (await retry(ctx, deadline, () => ctx.client.listSnapshots(vm))).some((s) => s.name === name);
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    return null;
  }
}

export async function advanceSnapshot(ctx: JobCtx, job: JobRow): Promise<void> {
  const taking = job.kind === 'snapshot_create';
  // What to show if Proxmox cannot be asked at the end.
  const before = (getVm(ctx.db, job.vm_id) as VmRow).state as 'running' | 'stopped';
  let row: SnapshotRow | undefined;
  try {
    row = snapshotOf(ctx, job);
    const name = row.pve_name;
    /** Taking is done once the snapshot is complete; removing only once the name is gone. */
    const done = async (vm: Parameters<TaskSpec['send']>[0]) => {
      const found = (await ctx.client.listSnapshots(vm)).find((s) => s.name === name);
      return taking ? found?.complete === true : found === undefined;
    };
    await runTask(ctx, job, {
      failure: 'SNAPSHOT_FAILED',
      // Removing a snapshot can take long on slow storage.
      minutes: ctx.config.cloneTimeoutMs / MINUTE,
      repeatable: true,
      done,
      send: (vm) => (taking ? ctx.client.createSnapshot(vm, name) : ctx.client.deleteSnapshot(vm, name)),
    });
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'SNAPSHOT_FAILED');
    // A snapshot that was certainly not made frees its place. In any doubt the row stays and counts.
    const gone = row !== undefined && !(err instanceof TaskStillRunning) && (await isListed(ctx, job, row.pve_name)) === false;
    const id = row?.id;
    finish(ctx, job, {
      ...(await realStatus(ctx, job, before)), vmError: error, jobError: error,
      also: (db) => {
        if (id === undefined) return;
        if (gone && taking) deleteSnapshotRow(db, id);
        else setSnapshotState(db, id, 'unknown');
      },
    });
    return;
  }
  const { id } = row;
  finish(ctx, job, {
    ...(await realStatus(ctx, job, before)),
    also: (db) => (taking ? setSnapshotState(db, id, 'ready') : deleteSnapshotRow(db, id)),
  });
}

/** Two steps: the disks go back, then the VM's settings are put to what they are now. */
export async function advanceRollback(ctx: JobCtx, job: JobRow): Promise<void> {
  try {
    if (job.step === 'rollback') {
      const { pve_name: name } = snapshotOf(ctx, job);
      // Repeating it is harmless: the VM stays stopped and the result is the same.
      await runTask(ctx, job, {
        failure: 'ROLLBACK_FAILED',
        minutes: ctx.config.cloneTimeoutMs / MINUTE,
        repeatable: true,
        taskType: 'qmrollback',
        noTimeLimit: true,
        send: (vm) => {
          // Proxmox would stop a running VM to do this. Nobody asked for that.
          if (vm.status !== 'stopped') throw new JobFailure('ROLLBACK_FAILED', 'The VM is running.');
          return ctx.client.rollback(vm, name);
        },
      });
      save(ctx, job, { step: 'normalise' });
    }
    await normalise(ctx, job, 'ROLLBACK_FAILED');
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'ROLLBACK_FAILED');
    // Given up because its server is off: the disks may be half changed, so nobody may start the VM.
    if (err instanceof TaskStillRunning) {
      finish(ctx, job, { state: 'cleanup_failed', vmError: error, jobError: error });
      return;
    }
    const vmPatch = await syncAfterFailure(ctx, job);
    finish(ctx, job, { ...(await realStatus(ctx, job, 'stopped')), vmPatch, vmError: error, jobError: error });
    return;
  }
  const vmPatch = await syncFromConfig(ctx, job, 'disk');
  finish(ctx, job, { ...(await realStatus(ctx, job, 'stopped')), vmPatch });
}
