'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, auth } from './api';

export interface Me {
  user: { id: string; kind: 'owner' | 'dealer'; login: string; name: string; email: string; role: string; perms: string[] };
  tenant: null | { id: string; name: string; logo: string; dealerCode: string; status: string; domains: string[]; siteUrl: string; features: Record<string, boolean> };
  support: { email?: string; phone?: string; note?: string };
  catalog: {
    permissions: Record<string, { label: string; desc: string }>;
    roles: Record<string, { label: string; desc: string; perms: string[] }>;
    customAllowed: string[];
  };
}

interface Ctx {
  me: Me | null;
  loading: boolean;
  reload: () => Promise<void>;
  logout: () => void;
  can: (...perms: string[]) => boolean;
}

const SessionContext = createContext<Ctx>({ me: null, loading: true, reload: async () => {}, logout: () => {}, can: () => false });

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const router = useRouter();
  const retry = useRef<{ timer: ReturnType<typeof setTimeout> | null; tries: number }>({ timer: null, tries: 0 });

  const reload = useCallback(async () => {
    if (retry.current.timer) clearTimeout(retry.current.timer);
    retry.current.timer = null;
    if (!auth.token()) {
      setMe(null);
      setLoading(false);
      return;
    }
    try {
      setMe(await api<Me>('/auth/me'));
    } catch (e) {
      // Server busy or restarting (5xx, 429, no connection): the login is still good, so nobody is sent to the login
      // page. An open page stays as it is; a page that is just loading asks again until the server answers.
      const status = e instanceof ApiError ? e.status : 0;
      const refused = status >= 400 && status < 500 && status !== 408 && status !== 429 && status !== 401;
      if (auth.token() && !refused) {
        setOffline(true);
        const wait = Math.min(10000, 1500 * 2 ** retry.current.tries++);
        retry.current.timer = setTimeout(() => void reload(), wait);
        return;
      }
      setMe(null);
    }
    retry.current.tries = 0;
    setOffline(false);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
    const r = retry.current;
    return () => {
      if (r.timer) clearTimeout(r.timer);
    };
  }, [reload]);

  const logout = useCallback(() => {
    auth.clear();
    setMe(null);
    router.replace('/login');
  }, [router]);

  const can = useCallback((...perms: string[]) => !!me && perms.some((p) => me.user.perms.includes(p)), [me]);

  return (
    <SessionContext.Provider value={{ me, loading, reload, logout, can }}>
      {children}
      {offline && (
        <div role="status" className="fixed inset-x-0 bottom-5 z-[60] mx-auto w-fit max-w-[calc(100%-2rem)] rounded-lg bg-[#0F172A] px-4 py-2.5 text-sm font-medium text-white shadow-lg">
          The server is not answering right now. You are still logged in. Trying again…
        </div>
      )}
    </SessionContext.Provider>
  );
}

export const useSession = () => useContext(SessionContext);
