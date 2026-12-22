import { useEffect } from 'react';
import { usePolling, type Polled } from '../../usePolling.ts';

/** Data shown on a VM's tab: loaded again when a job on the VM ends, so its outcome shows at once. */
export function useVmData<T>(load: () => Promise<T>, id: string, busy: boolean): Polled<T> {
  const polled = usePolling(load, () => busy, id);
  const { reload } = polled;
  useEffect(() => void reload(), [busy, reload]);
  return polled;
}
