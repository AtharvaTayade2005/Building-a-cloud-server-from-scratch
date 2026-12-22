// Restart, reset, pause and resume.
import type { JobRow } from '../db/jobs.js';
import { ensureFirewall } from './firewall.js';
import { finish } from './outcome.js';
import { realStatus, requireSafeConfig } from './power.js';
import { runTask, type TaskSpec } from './run-task.js';
import { describeError, MINUTE, sleep, Stopped, Superseded, type JobCtx } from './wait-task.js';

type PowerKind = 'reboot' | 'reset' | 'pause' | 'resume';

/**
 * A reboot task ends when the guest is off; Proxmox starts it again a little later. Waiting for that keeps the VM
 * from being shown as stopped, which would invite changes that are only meant for a stopped one.
 */
async function waitUntilStarted(ctx: JobCtx, job: JobRow): Promise<void> {
  const until = performance.now() + ctx.config.timing.rebootStartMs;
  while ((await realStatus(ctx, job, 'stopped')).state !== 'running' && performance.now() < until) {
    await sleep(ctx, ctx.config.timing.taskPollMs);
  }
}

function specFor(ctx: JobCtx, job: JobRow, kind: PowerKind): TaskSpec {
  const base = { failure: 'POWER_FAILED' as const, minutes: 5 };
  switch (kind) {
    case 'reboot':
      return {
        ...base, repeatable: false, after: () => waitUntilStarted(ctx, job),
        send: (vm) => ctx.client.reboot(vm, ctx.config.timing.shutdownSeconds),
      };
    case 'reset':
      return { ...base, repeatable: false, send: (vm) => ctx.client.reset(vm) };
    case 'pause':
      return { ...base, repeatable: true, done: async (vm) => vm.paused, send: (vm) => ctx.client.suspend(vm) };
    case 'resume':
      return { ...base, repeatable: true, done: async (vm) => !vm.paused, send: (vm) => ctx.client.resume(vm) };
  }
}

export async function advancePowerAction(ctx: JobCtx, job: JobRow): Promise<void> {
  const kind = job.kind as PowerKind;
  try {
    // A restart starts the VM again, so the settings it will start with are checked first.
    if (kind === 'reboot' && job.upid === null && job.submitted_at === null) {
      await ensureFirewall(ctx, job);
      await requireSafeConfig(ctx, job, ctx.now() + 5 * MINUTE);
    }
    await runTask(ctx, job, specFor(ctx, job, kind));
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'POWER_FAILED');
    if (kind === 'reboot' && error.code === 'POWER_FAILED' && /timeout|in time/i.test(error.detail ?? '')) error.code = 'SHUTDOWN_TIMEOUT';
    // The reboot may well be under way.
    if (kind === 'reboot' && error.code === 'ACTION_UNKNOWN') await waitUntilStarted(ctx, job);
    finish(ctx, job, { ...(await realStatus(ctx, job, 'running')), vmError: error, jobError: error });
    return;
  }
  finish(ctx, job, await realStatus(ctx, job, 'running'));
}
