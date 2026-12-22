// After a job that changes a VM's size, the database is told what the VM really has, whether the job worked or not.
import type { SizeId } from '../api-types.js';
import type { JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import { coresOf, findDisks, memoryMb } from '../proxmox/parse.js';
import type { VmConfig } from '../proxmox/types.js';
import { SIZES } from '../sizes.js';
import type { VmPatch } from './outcome.js';
import { guard } from './power.js';
import { Stopped, Superseded, type JobCtx } from './wait-task.js';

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
