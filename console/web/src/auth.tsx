import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Me } from '../../server/src/api-types.ts';
import { api, ApiError, setLoggedOutHandler } from './api.ts';

interface Auth {
  /** undefined while we don't know yet, null when logged out. */
  me: Me | null | undefined;
  problem: ApiError | null;
  setMe(me: Me | null): void;
  refresh(): Promise<void>;
}
const Context = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [problem, setProblem] = useState<ApiError | null>(null);

  const refresh = useCallback(async () => {
    try {
      setMe(await api.me());
      setProblem(null);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.status === 401) setMe(null);
      else setProblem(error);
    }
  }, []);

  useEffect(() => {
    setLoggedOutHandler(() => setMe(null));
    void refresh();
  }, [refresh]);

  const value = useMemo(() => ({ me, problem, setMe, refresh }), [me, problem, refresh]);
  return <Context value={value}>{children}</Context>;
}

export function useAuth(): Auth {
  const auth = useContext(Context);
  if (!auth) throw new Error('useAuth needs AuthProvider');
  return auth;
}

/** For pages that are only shown after login. */
export function useMe(): Me {
  const { me } = useAuth();
  if (!me) throw new Error('This page needs a logged-in user');
  return me;
}
