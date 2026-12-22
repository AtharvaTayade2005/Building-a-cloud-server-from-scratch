// Send one change to Proxmox, wait for it, and carry on correctly after a crash or a lost reply.
import { updateJob, type JobOptions, type JobRow } from '../db/jobs.js';
import type { ErrorCode } from '../errors.js';
import { PveError, PveUnreachable } from '../proxmox/client.js';
import { GuardError, type ManagedVm } from '../proxmox/guard.js';
import { guard } from './power.js';
import { check, JobFailure, MINUTE, retry, save, sleep, Stopped, Superseded, waitTask, type JobCtx } from './wait-task.js';

export interface TaskSpec {
  failure: ErrorCode;
  minutes: number;
  /** Proxmox already shows the wanted result. Leave out if that cannot be seen. */
  done?: (vm: ManagedVm) => Promise<boolean>;
  /** Sends once. Returns a UPID, or null for a change that is made at once. */
  send: (vm: ManagedVm) => Promise<string | null>;
  /** False for a request that must never run twice. */
  repeatable: boolean;
  /** The task replaces the VM's settings, so while it runs the console may not recognise the VM. */
  hidesVm?: boolean;
}

const MAX_SENDS = 3;

export async function runTask(ctx: JobCtx, job: JobRow, spec: TaskSpec): Promise<void> {
  const deadline = ctx.now() + spec.minutes * MINUTE;
  const options = () => JSON.parse(job.options) as JobOptions;
  const clear = () => save(ctx, job, { upid: null, submitted_at: null });
  // Done. The next request of the same job gets its own count of sends.
  const finished = () => save(ctx, job, { upid: null, submitted_at: null, options: JSON.stringify({ ...options(), sends: undefined }) });
  const isDone = async (vm: ManagedVm) => spec.done !== undefined && (await retry(ctx, deadline, () => spec.done!(vm)));

  for (;;) {
    check(ctx);
    if (job.upid) {
      const upid = job.upid;
      const result = await waitTask(ctx, upid, deadline);
      if (!result) {
        try {
          await ctx.client.stopTask(upid);
          await waitTask(ctx, upid, ctx.now() + 5 * MINUTE);
        } catch (err) {
          if (err instanceof Stopped) throw err;
          ctx.log(`job ${job.id}: could not stop a task that took too long`);
        }
        throw new JobFailure(spec.failure, 'Proxmox did not finish in time.');
      }
      clear();
      // A task can fail although the result is there.
      if (result.ok || (spec.done !== undefined && (await isDone(await guard(ctx, job, ctx.now()))))) return finished();
      throw new JobFailure(spec.failure, result.exit);
    }

    if (ctx.now() >= deadline) throw new JobFailure(spec.failure, 'Timed out.');
    let vm: ManagedVm;
    try {
      vm = await guard(ctx, job, deadline);
    } catch (err) {
      if (!(spec.hidesVm && job.submitted_at !== null && err instanceof GuardError)) throw err;
      await sleep(ctx, ctx.config.timing.taskPollMs);
      continue;
    }
    if (vm.lock) {
      // After sending, the lock is most likely our own work.
      if (job.submitted_at === null) throw new JobFailure(spec.failure, `VM is locked (${vm.lock})`);
      await sleep(ctx, ctx.config.timing.taskPollMs);
      continue;
    }
    if (await isDone(vm)) return finished();
    if (job.submitted_at !== null) {
      // Sent, perhaps, but the task ID was never saved.
      if (!spec.repeatable) throw new JobFailure('ACTION_UNKNOWN');
      if (ctx.now() - job.submitted_at < ctx.config.timing.reconcileWaitMs) {
        await sleep(ctx, ctx.config.timing.taskPollMs);
        continue;
      }
    }

    const sends = options().sends ?? 0;
    if (sends >= MAX_SENDS) throw new JobFailure(spec.failure, 'Proxmox did not do it after several attempts.');
    save(ctx, job, { submitted_at: ctx.now(), options: JSON.stringify({ ...options(), sends: sends + 1 }) });
    try {
      const upid = await spec.send(vm);
      if (upid === null) {
        if (!spec.done) return finished();
        clear();
        continue;
      }
      // Saved even while shutting down, so the next start does not have to guess.
      if (!updateJob(ctx.db, job, { upid, node: vm.node })) throw new Superseded();
    } catch (err) {
      check(ctx);
      if (err instanceof PveUnreachable) {
        // It never left: nothing to find out about.
        if (!err.maybeSent) save(ctx, job, { submitted_at: null, options: JSON.stringify({ ...options(), sends }) });
        await sleep(ctx, ctx.config.timing.taskPollMs);
      } else if (err instanceof PveError && /detected modified configuration/.test(err.pveMessage)) {
        clear();
      } else {
        throw err;
      }
    }
  }
}
