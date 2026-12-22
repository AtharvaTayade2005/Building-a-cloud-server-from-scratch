import type { SizeId } from '../../server/src/api-types.ts';

export const SIZE_NAME: Record<SizeId, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

export const gb = (mb: number): string => `${mb / 1024} GB`;

/** A VM's size, written the same way on every page. */
export const specs = (vm: { cores: number; memoryMb: number; diskGb: number }): string =>
  `${vm.cores} vCPU, ${gb(vm.memoryMb)} memory, ${vm.diskGb} GB disk`;

/** Bytes per second in words, for example "12 KB/s". */
export function rate(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B/s`;
  const [value, unit] = bytes < 1024 ** 2 ? [bytes / 1024, 'KB/s'] : [bytes / 1024 ** 2, 'MB/s'];
  return `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
}

/** How long something has been running, to the two largest units. */
export function lasting(seconds: number): string {
  const [days, hours, minutes] = [Math.floor(seconds / 86_400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60];
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return minutes > 0 ? `${minutes} min` : 'Less than a minute';
}

export function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "vm.launch" -> "Vm launch", for actions without a nicer label. */
export function plain(action: string): string {
  const text = action.replaceAll(/[._-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
