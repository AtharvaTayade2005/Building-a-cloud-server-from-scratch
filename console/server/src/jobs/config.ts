// Changing the size and "start at boot". After a job that changes a VM's size, the database is told what the VM
// really has, whether the job worked or not.
import type { SizeId } from '../api-types.js';
import type { JobOptions, JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import { coresOf, findDisks, memoryMb } from '../proxmox/parse.js';
import type { VmConfig } from '../proxmox/types.js';
import { SIZES } from '../sizes.js';
import { finish, type VmPatch } from './outcome.js';
import { guard, realStatus } from './power.js';
import { runTask, type TaskSpec } from './run-task.js';
import { describeError, Stopped, Superseded, type JobCtx } from './wait-task.js';

/** The size columns as the config shows them. */
export function sizesFrom(config: VmConfig, row: Pick<VmRow, 'disk_gb' | 'size'>, which: 'all' | 'disk'): VmPatch {
  const disks = findDisks(config);
  const attached = disks.filter((d) => /^(scsi|virtio|sata|ide)\d+$/.test(d.name) && !d.isCdrom && !d.isCloudInit);
  let diskGb = Math.ceil(attached.reduce((sum, d) => sum + d.sizeGb, 0));
  // A detached ("unused") disk still takes up space, and its size is not shown: never count less than before.
  if (disks.some((d) => d.name.startsWith('unused'))) diskGb = Math.max(diskGb, row.disk_gb);
  if (which === 'disk') return { disk_gb: diskGb };
  const cores = coresOf(config);
  const memory = memoryMb(config);
  const known = Object.values(SIZES).find((s) => s.cores === cores && s.memoryMb === memory);
  return { cores, memory_mb: memory, disk_gb: diskGb, size: (known?.id ?? row.size) as SizeId };
}

/** undefined if the config cannot be read; then the larger reservation simply stays. */
export async function syncFromConfig(ctx: JobCtx, job: JobRow, which: 'all' | 'disk'): Promise<VmPatch | undefined> {
  try {
    const vm = await guard(ctx, job, ctx.now());
    const config = await ctx.client.getConfig(vm.node, vm.vmid);
    return sizesFrom(config, getVm(ctx.db, job.vm_id) as VmRow, which);
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    ctx.log(`job ${job.id}: could not read the VM's size afterwards`);
    return undefined;
  }
}

/** A settings change is made at once, so it can safely be sent again. */
function settingsSpec(ctx: JobCtx, params: Record<string, string>, matches: (c: VmConfig) => boolean): TaskSpec {
  return {
    failure: 'CONFIGURE_FAILED',
    minutes: 5,
    repeatable: true,
    done: async (vm) => matches(await ctx.client.getConfig(vm.node, vm.vmid)),
    send: async (vm) => {
      await ctx.client.setConfig(vm, params);
      return null;
    },
  };
}

export async function advanceChangeSize(ctx: JobCtx, job: JobRow): Promise<void> {
  const size = SIZES[(JSON.parse(job.options) as JobOptions).size as SizeId];
  const params = { cores: String(size.cores), sockets: '1', memory: String(size.memoryMb) };
  const matches = (c: VmConfig) => Number(c['cores']) === size.cores && Number(c['sockets'] ?? 1) === 1 && memoryMb(c) === size.memoryMb;
  try {
    await runTask(ctx, job, settingsSpec(ctx, params, matches));
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'CONFIGURE_FAILED');
    const vmPatch = await syncFromConfig(ctx, job, 'all');
    finish(ctx, job, { ...(await realStatus(ctx, job, 'stopped')), vmPatch, vmError: error, jobError: error });
    return;
  }
  finish(ctx, job, { state: 'stopped', vmPatch: await syncFromConfig(ctx, job, 'all') });
}

export async function advanceStartAtBoot(ctx: JobCtx, job: JobRow): Promise<void> {
  const onboot = (JSON.parse(job.options) as JobOptions).onboot === true;
  const before = (getVm(ctx.db, job.vm_id) as VmRow).state as 'running' | 'stopped';
  try {
    const matches = (c: VmConfig) => Number(c['onboot'] ?? 0) === Number(onboot);
    await runTask(ctx, job, settingsSpec(ctx, { onboot: onboot ? '1' : '0' }, matches));
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'CONFIGURE_FAILED');
    finish(ctx, job, { ...(await realStatus(ctx, job, before)), vmError: error, jobError: error });
    return;
  }
  finish(ctx, job, { ...(await realStatus(ctx, job, before)), vmPatch: { start_at_boot: onboot ? 1 : 0 } });
}
