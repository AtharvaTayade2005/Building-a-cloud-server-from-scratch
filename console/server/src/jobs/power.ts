// Start and stop. Both are safe to repeat: if a reply is lost, the VM's real status shows what happened.
import type { JobOptions, JobRow } from '../db/jobs.js';
import { getUser } from '../db/users.js';
import { getVm, type VmRow } from '../db/vms.js';
import { PveUnreachable } from '../proxmox/client.js';
import { assertManaged, type ManagedVm } from '../proxmox/guard.js';
import { coresOf, listNets, memoryMb } from '../proxmox/parse.js';
import { ensureFirewall } from './firewall.js';
import { finish } from './outcome.js';
import {
  describeError, JobFailure, MINUTE, retry, save, sleep, Stopped, Superseded, transientRead, waitTask, type JobCtx,
} from './wait-task.js';

export const guard = (ctx: JobCtx, job: JobRow, deadline: number): Promise<ManagedVm> =>
  retry(ctx, deadline, () => assertManaged(ctx, job.vm_id));

/**
 * Run before anything that starts the VM. Both the settings in force and the pending ones must have every
 * network card on the allowed network, and no more processors or memory than the owner's VM was given.
 */
export async function requireSafeConfig(ctx: JobCtx, job: JobRow, deadline: number): Promise<void> {
  const vm = await guard(ctx, job, deadline);
  const row = getVm(ctx.db, job.vm_id) as VmRow;
  for (const pending of [false, true]) {
    const config = await retry(ctx, deadline, () => ctx.client.getConfig(vm.node, vm.vmid, pending));
    const nets = listNets(config);
    if (nets.length === 0 || nets.some((n) => n.bridge !== ctx.config.vmNetwork)) {
      throw new JobFailure('NETWORK_NOT_ALLOWED', nets.map((n) => `${n.name}: ${n.bridge ?? 'none'}`).join(', '));
    }
    const [cores, memory] = [coresOf(config), memoryMb(config)];
    if (!(cores <= row.cores && memory <= row.memory_mb)) {
      throw new JobFailure('SIZE_MISMATCH', `Proxmox has ${cores} vCPU and ${memory} MB; allowed are ${row.cores} and ${row.memory_mb}.`);
    }
  }
}

/** Starts the VM and returns when it runs. Used by "start" and as the last step of "create". */
export async function runStart(ctx: JobCtx, job: JobRow): Promise<void> {
  const deadline = ctx.now() + 5 * MINUTE;
  for (;;) {
    if (job.upid) {
      const result = await waitTask(ctx, job.upid, deadline);
      if (!result) throw new JobFailure('START_FAILED', 'Proxmox did not finish starting the VM in time.');
      if (!result.ok) throw new JobFailure('START_FAILED', result.exit);
      return;
    }
    // Checked right before starting: the account may have been disabled while the VM was being made.
    const owner = () => {
      const row = getVm(ctx.db, job.vm_id) as VmRow;
      if (getUser(ctx.db, row.owner_id)?.disabled) throw new JobFailure('OWNER_DISABLED');
    };
    owner();
    await ensureFirewall(ctx, job);
    await requireSafeConfig(ctx, job, deadline);
    const vm = await guard(ctx, job, deadline);
    if (vm.status === 'running') return;
    owner();
    save(ctx, job, { submitted_at: ctx.now() });
    try {
      const upid = await ctx.client.start(vm);
      save(ctx, job, { upid, node: vm.node });
    } catch (err) {
      if (!(err instanceof PveUnreachable) || ctx.now() >= deadline) throw err;
      await sleep(ctx, ctx.config.timing.taskPollMs);
    }
  }
}

export interface RealStatus {
  state: 'running' | 'stopped';
  paused: boolean;
}

/** The state to show when a job ends: whatever Proxmox says, or the given one if it cannot be asked. */
export async function realStatus(ctx: JobCtx, job: JobRow, fallback: 'running' | 'stopped'): Promise<RealStatus> {
  const row = getVm(ctx.db, job.vm_id) as VmRow;
  const otherwise = { state: fallback, paused: fallback === 'running' && row.paused === 1 };
  try {
    const vm = (await ctx.client.listVms()).find((v) => v.vmid === row.vmid);
    if (!vm) return otherwise;
    const { status, qmpstatus } = await ctx.client.getStatus(vm.node, vm.vmid);
    if (status !== 'running' && status !== 'stopped') return otherwise;
    return { state: status, paused: status === 'running' && qmpstatus === 'paused' };
  } catch (err) {
    if (!transientRead(err)) ctx.log('could not read the VM status after a failure');
    return otherwise;
  }
}

export async function advanceStart(ctx: JobCtx, job: JobRow): Promise<void> {
  try {
    await runStart(ctx, job);
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'START_FAILED');
    finish(ctx, job, { ...(await realStatus(ctx, job, 'stopped')), vmError: error, jobError: error });
    return;
  }
  finish(ctx, job, { state: 'running' });
}

async function runStop(ctx: JobCtx, job: JobRow): Promise<void> {
  const force = (JSON.parse(job.options) as JobOptions).stopMode === 'force';
  const deadline = ctx.now() + 5 * MINUTE;
  for (;;) {
    if (job.upid) {
      const result = await waitTask(ctx, job.upid, deadline);
      if (result?.ok) return;
      // The task failed, but the VM may be off anyway (the guest shut itself down).
      const vm = await guard(ctx, job, ctx.now());
      if (vm.status === 'stopped') return;
      const timedOut = !force && (!result || /timeout/i.test(result.exit));
      throw new JobFailure(timedOut ? 'SHUTDOWN_TIMEOUT' : 'STOP_FAILED', result?.exit);
    }
    const vm = await guard(ctx, job, deadline);
    if (vm.status === 'stopped') return;
    save(ctx, job, { submitted_at: ctx.now() });
    try {
      const upid = force ? await ctx.client.stop(vm) : await ctx.client.shutdown(vm, ctx.config.timing.shutdownSeconds);
      save(ctx, job, { upid, node: vm.node });
    } catch (err) {
      if (!(err instanceof PveUnreachable) || ctx.now() >= deadline) throw err;
      await sleep(ctx, ctx.config.timing.taskPollMs);
    }
  }
}

export async function advanceStop(ctx: JobCtx, job: JobRow): Promise<void> {
  try {
    await runStop(ctx, job);
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'STOP_FAILED');
    finish(ctx, job, { ...(await realStatus(ctx, job, 'running')), vmError: error, jobError: error });
    return;
  }
  ctx.hub.closeByVm(job.vm_id);
  finish(ctx, job, { state: 'stopped' });
}
