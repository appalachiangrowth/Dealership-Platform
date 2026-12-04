'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, auth } from './api';
import { allDealers, allowed, canDealer, type PlatformPerm } from './platform-access';

export interface Me {
  user: {
    id: string;
    kind: 'owner' | 'dealer';
    login: string;
    name: string;
    email: string;
    role: string;
    perms: string[];
    /** Platform Admin logins: SUPER_ADMIN (everything) or MEMBER (only platformPerms) */
    platformRole?: 'SUPER_ADMIN' | 'MEMBER';
    platformPerms?: string[];
    /** Platform Admin logins: every dealership, or only allowedTenantIds */
    dealerAccessMode?: 'ALL' | 'SELECTED';
    allowedTenantIds?: string[];
    allowedDealerships?: { id: string; name: string }[];
  };
  tenant: null | { id: string; name: string; logo: string; dealerCode: string; status: string; domains: string[]; siteUrl: string; features: Record<string, boolean> };
  support: { email?: string; phone?: string; note?: string };
  catalog: {
    permissions: Record<string, { label: string; desc: string }>;
    roles: Record<string, { label: string; desc: string; perms: string[] }>;
    customAllowed: string[];
  };
  /** Platform Admin Teams & Permissions catalog (owner logins only) */
  platformCatalog?: {
    permissions: Record<string, { label: string; desc: string; pages?: string[] }>;
    roles: Record<string, { label: string; desc: string }>;
    presets: Record<string, { label: string; desc: string; perms: string[] }>;
  };
}

interface Ctx {
  me: Me | null;
  loading: boolean;
  reload: () => Promise<void>;
  logout: () => void;
  can: (...perms: string[]) => boolean;
  /** Platform Admin: Super Admin, or a team member with ANY of these modules */
  canPlatform: (...perms: PlatformPerm[]) => boolean;
  /** Platform Admin: the login may open this dealership (no argument: every dealership) */
  canDealership: (tenantId?: string) => boolean;
}

const SessionContext = createContext<Ctx>({ me: null, loading: true, reload: async () => {}, logout: () => {}, can: () => false, canPlatform: () => false, canDealership: () => false });

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const reload = useCallback(async () => {
    if (!auth.token()) {
      setMe(null);
      setLoading(false);
      return;
    }
    try {
      setMe(await api<Me>('/auth/me'));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const logout = useCallback(() => {
    auth.clear();
    setMe(null);
    router.replace('/login');
  }, [router]);

  const can = useCallback((...perms: string[]) => !!me && perms.some((p) => me.user.perms.includes(p)), [me]);
  const canPlatform = useCallback((...perms: PlatformPerm[]) => me?.user.kind === 'owner' && allowed(me.user, perms), [me]);
  const canDealership = useCallback(
    (tenantId?: string) => me?.user.kind === 'owner' && (tenantId === undefined ? allDealers(me.user) : canDealer(me.user, tenantId)),
    [me],
  );

  return <SessionContext.Provider value={{ me, loading, reload, logout, can, canPlatform, canDealership }}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);
