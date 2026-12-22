// Disk lines in a VM's config: making, detaching and freeing volumes.
import { ApiError } from './errors.js';
import type { SimVm } from './state.js';

export const DISK_KEY = /^(scsi|virtio|sata|ide|unused)\d+$/;

export const volumeOf = (value: string | number | undefined): string => String(value ?? '').split(',')[0] ?? '';

export function allocate(vm: SimVm, storage: string, sizeGb: number): string {
  const used = new Set([vm.config, ...(vm.snapshots ?? []).map((s) => s.config)].flatMap((c) => Object.values(c).map(volumeOf)));
  let n = 0;
  while (used.has(`${storage}:vm-${vm.vmid}-disk-${n}`)) n += 1;
  return `${storage}:vm-${vm.vmid}-disk-${n},size=${sizeGb}G`;
}

/** Keeps a volume that is no longer plugged in as "unusedN". */
export function detach(config: Record<string, string | number>, volid: string): void {
  if (Object.entries(config).some(([k, v]) => k.startsWith('unused') && volumeOf(v) === volid)) return;
  let n = 0;
  while (config[`unused${n}`] !== undefined) n += 1;
  config[`unused${n}`] = volid;
}

export function replaceDisk(vm: SimVm, key: string, value: string): void {
  const old = volumeOf(vm.config[key]);
  if (old) detach(vm.config, old);
  vm.config[key] = value;
}

/** "delete=scsi1": with force the volume is freed, without it the disk is only unplugged. */
export function removeKey(vm: SimVm, key: string, force: boolean): void {
  const volid = volumeOf(vm.config[key]);
  if (!volid) return;
  const frees = force || key.startsWith('unused');
  if (frees && (vm.snapshots ?? []).some((s) => Object.values(s.config).some((v) => volumeOf(v) === volid))) {
    throw new ApiError(500, `unable to delete '${volid}' - volume is still in use (snapshot?)`);
  }
  delete vm.config[key];
  if (!frees) detach(vm.config, volid);
}
