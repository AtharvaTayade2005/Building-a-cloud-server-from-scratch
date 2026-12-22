import type { SizeId } from '../../server/src/api-types.ts';

export const SIZE_NAME: Record<SizeId, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

export const gb = (mb: number): string => `${mb / 1024} GB`;

/** A VM's size, written the same way on every page. */
export const specs = (vm: { cores: number; memoryMb: number; diskGb: number }): string =>
  `${vm.cores} vCPU, ${gb(vm.memoryMb)} memory, ${vm.diskGb} GB disk`;

export function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "vm.launch" -> "Vm launch", for actions without a nicer label. */
export function plain(action: string): string {
  const text = action.replaceAll(/[._-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
