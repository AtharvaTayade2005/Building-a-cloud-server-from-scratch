export const gb = (mb: number): string => `${mb / 1024} GB`;

export function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "vm.launch" -> "Vm launch", for actions without a nicer label. */
export function plain(action: string): string {
  const text = action.replaceAll(/[._-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
