// Changing the size and "start at boot". After a job that changes a VM's size, the database is told what the VM
// really has, whether the job worked or not.
import type { SizeId } from '../api-types.js';
import type { JobOptions, JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import type { ErrorCode } from '../errors.js';
import { coresOf, findDisks, listNets, memoryMb, volumeOf } from '../proxmox/parse.js';
import type { ManagedVm } from '../proxmox/guard.js';
import type { VmConfig } from '../proxmox/types.js';
import { SIZES } from '../sizes.js';
import { applyFirewall, ensureFirewall } from './firewall.js';
import { finish, type VmPatch } from './outcome.js';
import { guard, realStatus, requireSafeConfig } from './power.js';
import { runTask, type TaskSpec } from './run-task.js';
import { describeError, JobFailure, MINUTE, retry, Stopped, Superseded, type JobCtx } from './wait-task.js';

/** Proxmox's two views of a VM's settings: in force now, and as they will be once waiting changes are applied. */
export const bothViews = async (ctx: Pick<JobCtx, 'client'>, vm: ManagedVm): Promise<[VmConfig, VmConfig]> =>
  [await ctx.client.getConfig(vm.node, vm.vmid), await ctx.client.getConfig(vm.node, vm.vmid, true)];

/**
 * The size columns as the config shows them. A change that is waiting, or a removal that is not finished, shows in
 * only one of the two views, so every disk in either is counted, and the larger processors and memory.
 */
export function sizesFrom(views: VmConfig[], row: Pick<VmRow, 'disk_gb' | 'size' | 'cores' | 'memory_mb'>, which: 'all' | 'disk'): VmPatch {
  const volumes = new Map<string, number>();
  let unused = false;
  for (const config of views) {
    for (const d of findDisks(config)) {
      if (d.name.startsWith('unused')) unused = true;
      if (!/^(scsi|virtio|sata|ide)\d+$/.test(d.name) || d.isCdrom || d.isCloudInit) continue;
      const volume = volumeOf(config[d.name]);
      volumes.set(volume, Math.max(d.sizeGb, volumes.get(volume) ?? 0));
    }
  }
  let diskGb = Math.ceil([...volumes.values()].reduce((sum, gb) => sum + gb, 0));
  // A detached ("unused") disk still takes up space, and its size is not shown: never count less than before.
  if (unused) diskGb = Math.max(diskGb, row.disk_gb);
  if (which === 'disk') return { disk_gb: diskGb };
  const realCores = Math.max(...views.map(coresOf));
  const realMemory = Math.max(...views.map(memoryMb));
  // A sync may only confirm or lower what was reserved. Recording a higher figure (set by someone in Proxmox)
  // would let the next start through without any limit having been checked.
  const cores = Math.min(realCores, row.cores);
  const memory = Math.min(realMemory, row.memory_mb);
  const fits = realCores <= row.cores && realMemory <= row.memory_mb;
  const known = fits ? Object.values(SIZES).find((s) => s.cores === realCores && s.memoryMb === realMemory) : undefined;
  return { cores, memory_mb: memory, disk_gb: diskGb, size: (known?.id ?? row.size) as SizeId };
}

/** undefined if the config cannot be read; then the larger reservation simply stays. */
export async function syncFromConfig(ctx: JobCtx, job: JobRow, which: 'all' | 'disk'): Promise<VmPatch | undefined> {
  try {
    const vm = await guard(ctx, job, ctx.now());
    return sizesFrom(await bothViews(ctx, vm), getVm(ctx.db, job.vm_id) as VmRow, which);
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    ctx.log(`job ${job.id}: could not read the VM's size afterwards`);
    return undefined;
  }
}

/**
 * After a rollback or restore that did not finish: the disks, and whether Proxmox really starts the VM at boot,
 * so the page does not say "On" while it is off, or the other way round.
 */
export async function syncAfterFailure(ctx: JobCtx, job: JobRow): Promise<VmPatch | undefined> {
  try {
    const vm = await guard(ctx, job, ctx.now());
    const views = await bothViews(ctx, vm);
    return {
      ...sizesFrom(views, getVm(ctx.db, job.vm_id) as VmRow, 'disk'),
      start_at_boot: Number(views[0]['onboot'] ?? 0) === 1 ? 1 : 0,
    };
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    ctx.log(`job ${job.id}: could not read the VM's settings afterwards`);
    return undefined;
  }
}

/** A settings change is made at once, so it can safely be sent again. */
function settingsSpec(
  ctx: JobCtx, params: Record<string, string>, matches: (c: VmConfig) => boolean, failure: ErrorCode = 'CONFIGURE_FAILED',
  stoppedOnly = false,
): TaskSpec {
  return {
    failure,
    minutes: 5,
    repeatable: true,
    done: async (vm) => matches(await ctx.client.getConfig(vm.node, vm.vmid)),
    send: async (vm) => {
      // On a running VM the change would only wait, while the console counted it as made.
      if (stoppedOnly && vm.status !== 'stopped') throw new JobFailure(failure, 'The VM is running.');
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
    await runTask(ctx, job, settingsSpec(ctx, params, matches, 'CONFIGURE_FAILED', true));
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'CONFIGURE_FAILED');
    const vmPatch = await syncFromConfig(ctx, job, 'all');
    finish(ctx, job, { ...(await realStatus(ctx, job, 'stopped')), vmPatch, vmError: error, jobError: error });
    return;
  }
  finish(ctx, job, { state: 'stopped', vmPatch: await syncFromConfig(ctx, job, 'all') });
}

const onbootSpec = (ctx: JobCtx, onboot: boolean, failure: ErrorCode) =>
  settingsSpec(ctx, { onboot: onboot ? '1' : '0' }, (c) => Number(c['onboot'] ?? 0) === Number(onboot), failure);

export async function advanceStartAtBoot(ctx: JobCtx, job: JobRow): Promise<void> {
  const onboot = (JSON.parse(job.options) as JobOptions).onboot === true;
  const before = (getVm(ctx.db, job.vm_id) as VmRow).state as 'running' | 'stopped';
  try {
    // Proxmox starts such a VM without the console, so it must be fit to start now, as before any start.
    if (onboot) {
      await ensureFirewall(ctx, job);
      await requireSafeConfig(ctx, job, ctx.now() + 5 * MINUTE);
    }
    await runTask(ctx, job, onbootSpec(ctx, onboot, 'CONFIGURE_FAILED'));
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'CONFIGURE_FAILED');
    finish(ctx, job, { ...(await realStatus(ctx, job, before)), vmError: error, jobError: error });
    return;
  }
  finish(ctx, job, { ...(await realStatus(ctx, job, before)), vmPatch: { start_at_boot: onboot ? 1 : 0 } });
}

/**
 * After the disks were put back to an earlier time, everything else is set to what it is now: only the disks
 * go back. A VM with a card on another network is left stopped, and the check before every start keeps it so.
 * Start at boot is off while this is not finished, because Proxmox starts such a VM without any check.
 */
export async function normalise(ctx: JobCtx, job: JobRow, failure: ErrorCode): Promise<void> {
  const deadline = ctx.now() + 5 * MINUTE;
  // Writes nothing if it is off already.
  await runTask(ctx, job, onbootSpec(ctx, false, failure));
  const vm = await guard(ctx, job, deadline);
  for (const pending of [false, true]) {
    const nets = listNets(await retry(ctx, deadline, () => ctx.client.getConfig(vm.node, vm.vmid, pending)));
    if (nets.length !== 1 || nets[0]?.name !== 'net0' || nets[0].bridge !== ctx.config.vmNetwork) {
      throw new JobFailure('NETWORK_NOT_ALLOWED', nets.map((n) => `${n.name}: ${n.bridge ?? 'none'}`).join(', '));
    }
  }
  const row = getVm(ctx.db, job.vm_id) as VmRow;
  const params = { cores: String(row.cores), sockets: '1', memory: String(row.memory_mb) };
  const matches = (c: VmConfig) =>
    Number(c['cores']) === row.cores && Number(c['sockets'] ?? 1) === 1 && memoryMb(c) === row.memory_mb;
  await runTask(ctx, job, settingsSpec(ctx, params, matches, failure));
  if (row.firewall !== null) await applyFirewall(ctx, job, failure);
  if (row.start_at_boot === 1) await runTask(ctx, job, onbootSpec(ctx, true, failure));
}
