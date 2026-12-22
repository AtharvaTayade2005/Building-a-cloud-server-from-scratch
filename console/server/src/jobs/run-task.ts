// Send one change to Proxmox, wait for it, and carry on correctly after a crash or a lost reply.
import { updateJob, type JobOptions, type JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import type { ErrorCode } from '../errors.js';
import { PveError, PveUnreachable } from '../proxmox/client.js';
import { GuardError, type ManagedVm } from '../proxmox/guard.js';
import { taskSucceeded } from '../proxmox/parse.js';
import { guard } from './power.js';
import {
  check, JobFailure, MINUTE, retry, save, sleep, Stopped, Superseded, transientRead, waitTask, type JobCtx,
} from './wait-task.js';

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
  /**
   * Proxmox's name for the task, for example "vzdump". With it, a request whose reply was lost is looked up in
   * Proxmox's task list before anything is sent again.
   */
  taskType?: string;
  /**
   * Stopping the task half way would destroy data, so it is followed until it ends however long that takes, and
   * given up only if its server is gone (see followTask). The job still stops with the console and carries on
   * after the next start. `minutes` then covers only the sending.
   */
  noTimeLimit?: boolean;
  /** Waits for what Proxmox does after the task has succeeded. The task ID stays saved meanwhile. */
  after?: () => Promise<void>;
}

/** The task was given up without having been seen to end: it may still finish. */
export class TaskStillRunning extends JobFailure {}

const MAX_SENDS = 3;
/**
 * How far the console's clock may be from the node's: an hour, because the cluster's own clock was set by hand.
 * Looking back far is safe, as older tasks are ruled out by the list saved before sending, which has the same window.
 */
const CLOCK_SLACK_SECONDS = 3600;
const since = (ms: number) => Math.floor(ms / 1000) - CLOCK_SLACK_SECONDS;

/** The task a lost request started, if Proxmox has one: ours, and not there before the request was sent. */
async function findTask(ctx: JobCtx, job: JobRow, type: string, deadline: number): Promise<string | undefined> {
  if (job.submitted_at === null || job.node === null) return undefined;
  const { vmid } = getVm(ctx.db, job.vm_id) as VmRow;
  const before = new Set(JSON.parse(job.baseline_upids ?? '[]') as string[]);
  const found = await retry(ctx, deadline, () => ctx.client.ownTasks(job.node as string, vmid, type, since(job.submitted_at as number)));
  return found.find((t) => !before.has(t.upid))?.upid;
}

/** True only if Proxmox answers and says so. Not being able to ask is no proof of anything. */
async function isNodeGone(ctx: JobCtx, node: string): Promise<boolean> {
  try {
    return !(await ctx.client.listNodes()).some((n) => n.node === node && n.online);
  } catch (err) {
    if (!transientRead(err)) throw err;
    return false;
  }
}

/**
 * Follows a task that has no time limit. A server that dies would otherwise hold the queue for good, so the task is
 * given up once, for `nodeLostMs` in a row, its status could not be read and Proxmox listed the server as off or
 * did not list it. Anything else starts the count again. The count is kept in memory on a clock that cannot be set,
 * so after a console restart it starts from nothing: that can only make the wait longer.
 */
async function followTask(ctx: JobCtx, upid: string, node: string, failure: ErrorCode): Promise<{ ok: boolean; exit: string }> {
  let goneSince: number | undefined;
  let wait = ctx.config.timing.taskPollMs;
  for (;;) {
    check(ctx);
    try {
      const status = await ctx.client.taskStatus(upid);
      if (!status.running) {
        const exit = status.exitstatus ?? 'unknown';
        return { ok: taskSucceeded(exit), exit };
      }
      goneSince = undefined;
      wait = ctx.config.timing.taskPollMs;
    } catch (err) {
      check(ctx);
      if (!transientRead(err)) throw err;
      if (await isNodeGone(ctx, node)) {
        goneSince ??= performance.now();
        if (performance.now() - goneSince >= ctx.config.timing.nodeLostMs) {
          throw new TaskStillRunning(failure, 'The server doing this is off.');
        }
      } else {
        goneSince = undefined;
      }
      wait = Math.min(wait * 2, ctx.config.timing.taskPollMs * 15);
    }
    await sleep(ctx, wait);
  }
}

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
      // Giving up leaves the task ID saved, so nothing is ever sent again.
      const result = spec.noTimeLimit
        ? await followTask(ctx, upid, job.node as string, spec.failure)
        : await waitTask(ctx, upid, deadline);
      if (result?.ok) await spec.after?.();
      if (!result) {
        let ended = false;
        try {
          await ctx.client.stopTask(upid);
          ended = (await waitTask(ctx, upid, ctx.now() + 5 * MINUTE)) !== null;
        } catch (err) {
          if (err instanceof Stopped) throw err;
          ctx.log(`job ${job.id}: could not stop a task that took too long`);
        }
        const Failure = ended ? JobFailure : TaskStillRunning;
        throw new Failure(spec.failure, 'Proxmox did not finish in time.');
      }
      clear();
      // A task can fail although the result is there.
      // A VM that is still locked after a failure was left half way, whatever its lists show.
      const there = async () => {
        const vm = await guard(ctx, job, ctx.now());
        return !vm.lock && (await isDone(vm));
      };
      if (result.ok || (spec.done !== undefined && (await there()))) return finished();
      throw new JobFailure(spec.failure, result.exit);
    }

    // Before anything else: the task may be waiting for its turn, running (and hiding the VM) or over.
    const found = spec.taskType ? await findTask(ctx, job, spec.taskType, deadline) : undefined;
    if (found) {
      save(ctx, job, { upid: found });
      continue;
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
    // What is already there, so an older task is never taken for the one about to be asked for.
    const earlier = spec.taskType
      ? await retry(ctx, deadline, () => ctx.client.ownTasks(vm.node, vm.vmid, spec.taskType as string, since(ctx.now())))
      : [];
    save(ctx, job, {
      submitted_at: ctx.now(), node: vm.node, baseline_upids: JSON.stringify(earlier.map((t) => t.upid)),
      options: JSON.stringify({ ...options(), sends: sends + 1 }),
    });
    /** Nothing was started, so the request does not count. */
    const notSent = () => save(ctx, job, { submitted_at: null, options: JSON.stringify({ ...options(), sends }) });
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
        if (!err.maybeSent) notSent();
        await sleep(ctx, ctx.config.timing.taskPollMs);
      } else if (err instanceof PveError && /detected modified configuration/.test(err.pveMessage)) {
        clear();
      } else if (err instanceof PveError && spec.repeatable && /can't lock file .*got timeout/.test(err.pveMessage)) {
        // Proxmox is still busy with this VM, perhaps with what was asked before: look again later.
        notSent();
        await sleep(ctx, ctx.config.timing.reconcileWaitMs);
      } else {
        // A refusal by the send's own checks: nothing left the console,
        // or one by Proxmox: no task was started.
        if (err instanceof JobFailure || err instanceof PveError) notSent();
        throw err;
      }
    }
  }
}
