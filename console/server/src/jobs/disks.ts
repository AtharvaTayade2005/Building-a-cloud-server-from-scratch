// Adding, growing and removing disks. The set of disks changes only while the VM has no snapshots, so a rollback
// never leaves a disk behind.
import type { JobOptions, JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import type { ErrorCode } from '../errors.js';
import { PveUnreachable } from '../proxmox/client.js';
import type { ManagedVm } from '../proxmox/guard.js';
import { attachedDisks, bootDisks, dataDisks, volumeOf } from '../proxmox/parse.js';
import type { VmConfig } from '../proxmox/types.js';
import { bothViews, syncFromConfig } from './config.js';
import { finish } from './outcome.js';
import { guard, realStatus } from './power.js';
import { runTask, type TaskSpec } from './run-task.js';
import {
  describeError, JobFailure, MINUTE, retry, save, sleep, Stopped, Superseded, waitTask, type JobCtx,
} from './wait-task.js';

export const MAX_EXTRA_DISKS = 4;
const SLOTS = Array.from({ length: 30 }, (_, i) => `scsi${i + 1}`);

const options = (job: JobRow) => JSON.parse(job.options) as JobOptions;

/** The disks that may be removed: every data disk that is not one the VM starts from. */
export const extraDisks = (config: VmConfig) => {
  const boot = new Set(['scsi0', ...bootDisks(config)]);
  return attachedDisks(config).filter((d) => !boot.has(d.name));
};

/**
 * Makes the disk at least `sizeGb` large. The size is read again each time and given as a total, so a repeated
 * or lost request can never grow the disk twice.
 */
export async function growDisk(ctx: JobCtx, job: JobRow, disk: string, sizeGb: number, failure: ErrorCode): Promise<void> {
  const deadline = ctx.now() + 30 * MINUTE;
  for (;;) {
    if (job.upid) {
      const result = await waitTask(ctx, job.upid, deadline);
      if (!result?.ok) throw new JobFailure(failure, result?.exit ?? 'Proxmox did not finish in time.');
      save(ctx, job, { upid: null, submitted_at: null });
    }
    let vm = await guard(ctx, job, deadline);
    const config = await retry(ctx, deadline, () => ctx.client.getConfig(vm.node, vm.vmid));
    const size = dataDisks(config).find((d) => d.name === disk)?.sizeGb;
    if (size === undefined) throw new JobFailure(failure === 'RESIZE_FAILED' ? 'VERIFY_FAILED' : failure, `The VM has no disk ${disk}.`);
    if (size >= sizeGb) return;
    vm = await guard(ctx, job, deadline);
    if (ctx.now() >= deadline) throw new JobFailure(failure, 'Timed out.');
    if (!vm.lock) {
      save(ctx, job, { submitted_at: ctx.now() });
      try {
        save(ctx, job, { upid: await ctx.client.resize(vm, disk, sizeGb) });
        continue;
      } catch (err) {
        if (!(err instanceof PveUnreachable)) throw err;
      }
    }
    await sleep(ctx, ctx.config.timing.taskPollMs);
  }
}

/** The settings as they will be: a change to a running VM can still be waiting. */
const configOf = (ctx: JobCtx, vm: ManagedVm) => ctx.client.getConfig(vm.node, vm.vmid, true);

/** Every line of either view: a slot is free, and a volume gone, only if both say so. */
export const merged = ([current, pending]: [VmConfig, VmConfig]): VmConfig => ({ ...current, ...pending });

async function requireNoSnapshots(ctx: JobCtx, job: JobRow): Promise<void> {
  const deadline = ctx.now() + 5 * MINUTE;
  const vm = await guard(ctx, job, deadline);
  if ((await retry(ctx, deadline, () => ctx.client.listSnapshots(vm))).length > 0) throw new JobFailure('HAS_SNAPSHOTS');
}

const diskTask = (send: TaskSpec['send'], done: NonNullable<TaskSpec['done']>): TaskSpec => ({
  failure: 'DISK_FAILED', minutes: 30, repeatable: true, done, send,
});

async function addDisk(ctx: JobCtx, job: JobRow): Promise<void> {
  const { sizeGb } = options(job);
  if (options(job).disk === undefined) {
    await requireNoSnapshots(ctx, job);
    const deadline = ctx.now() + 5 * MINUTE;
    const vm = await guard(ctx, job, deadline);
    const config = merged(await retry(ctx, deadline, () => bothViews(ctx, vm)));
    if (extraDisks(config).length >= MAX_EXTRA_DISKS) throw new JobFailure('TOO_MANY_DISKS');
    const slot = SLOTS.find((s) => config[s] === undefined);
    if (!slot) throw new JobFailure('TOO_MANY_DISKS');
    // Written down before anything is sent, so after a crash the same slot is looked at again.
    save(ctx, job, { options: JSON.stringify({ ...options(job), disk: slot }) });
  }
  const disk = options(job).disk as string;
  await runTask(ctx, job, diskTask(
    async (vm) => {
      const config = await configOf(ctx, vm);
      await ctx.client.setConfig(vm, { [disk]: `${ctx.config.pveStorage}:${sizeGb}`, digest: String(config['digest']) });
      return null;
    },
    async (vm) => (await configOf(ctx, vm))[disk] !== undefined,
  ));
}

/** Every place in the config that still points to the volume. */
const usesOf = (config: VmConfig, volid: string) =>
  Object.keys(config).filter((k) => /^(scsi|virtio|sata|ide|unused)\d+$/.test(k) && volumeOf(config[k]) === volid);

async function removeDisk(ctx: JobCtx, job: JobRow): Promise<void> {
  if (options(job).volid === undefined) {
    await requireNoSnapshots(ctx, job);
    const deadline = ctx.now() + 5 * MINUTE;
    const vm = await guard(ctx, job, deadline);
    const config = merged(await retry(ctx, deadline, () => bothViews(ctx, vm)));
    const { disk } = options(job);
    if (!extraDisks(config).some((d) => d.name === disk)) throw new JobFailure('DISK_NOT_FOUND');
    save(ctx, job, { options: JSON.stringify({ ...options(job), volid: volumeOf(config[disk as string]) }) });
  }
  const volid = options(job).volid as string;
  await runTask(ctx, job, diskTask(
    // "force" frees the volume. If Proxmox only unplugs it, the next round removes the "unused" line too.
    // Only lines that point to this very volume are ever named.
    async (vm) => {
      // A removal that did not finish is still in the settings in force, and no longer in the waiting ones.
      if (vm.status !== 'stopped') throw new JobFailure('DISK_FAILED', 'The VM is running.');
      const views = await bothViews(ctx, vm);
      const [key] = views.flatMap((config) => usesOf(config, volid));
      if (key) await ctx.client.setConfig(vm, { delete: key, force: '1', digest: String(views[1]['digest']) });
      return null;
    },
    async (vm) => (await bothViews(ctx, vm)).every((config) => usesOf(config, volid).length === 0),
  ));
}

export async function advanceDisk(ctx: JobCtx, job: JobRow): Promise<void> {
  const before = (getVm(ctx.db, job.vm_id) as VmRow).state as 'running' | 'stopped';
  try {
    if (job.kind === 'disk_add') await addDisk(ctx, job);
    else if (job.kind === 'disk_remove') await removeDisk(ctx, job);
    else {
      const { disk, sizeGb } = options(job);
      await growDisk(ctx, job, disk as string, sizeGb as number, 'DISK_FAILED');
    }
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'DISK_FAILED');
    const vmPatch = await syncFromConfig(ctx, job, 'disk');
    finish(ctx, job, { ...(await realStatus(ctx, job, before)), vmPatch, vmError: error, jobError: error });
    return;
  }
  const vmPatch = await syncFromConfig(ctx, job, 'disk');
  finish(ctx, job, { ...(await realStatus(ctx, job, before)), vmPatch });
}
