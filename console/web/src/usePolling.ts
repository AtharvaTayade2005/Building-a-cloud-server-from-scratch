import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api.ts';

const FAST_MS = 2000;
const SLOW_MS = 10_000;

export interface Polled<T> { data: T | undefined; error: ApiError | null; reload(): Promise<void> }

/**
 * Loads data and keeps it fresh: often while something is happening, slowly otherwise,
 * and not at all while the browser tab is hidden (nobody is looking, so don't load the server).
 * Pass a different `key` to load something else.
 */
export function usePolling<T>(load: () => Promise<T>, isBusy: (data: T) => boolean = () => false, key = ''): Polled<T> {
  const [state, setState] = useState<{ key: string; data?: T; error: ApiError | null }>({ key, error: null });
  const latest = useRef({ load, isBusy });
  latest.current = { load, isBusy };
  const run = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let round = 0; // an older, slower answer must not overwrite a newer one

    const tick = async () => {
      clearTimeout(timer);
      const mine = ++round;
      let delay = SLOW_MS;
      try {
        const data = await latest.current.load();
        if (stopped || mine !== round) return;
        setState({ key, data, error: null });
        if (latest.current.isBusy(data)) delay = FAST_MS;
      } catch (error) {
        if (stopped || mine !== round) return;
        if (!(error instanceof ApiError)) throw error;
        // Keep showing the last known data next to the error.
        setState((old) => ({ key, ...(old.key === key && old.data !== undefined ? { data: old.data } : {}), error }));
      }
      if (!document.hidden) timer = setTimeout(() => void tick(), delay);
    };
    run.current = tick;
    const onVisible = () => {
      if (document.hidden) clearTimeout(timer);
      else void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [key]);

  const reload = useCallback(() => run.current(), []);
  const current = state.key === key ? state : { data: undefined, error: null };
  return { data: current.data, error: current.error, reload };
}
