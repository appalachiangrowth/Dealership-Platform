'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  Gauge, Building2, Car, Inbox, Activity, Users, Palette, ToggleRight, Settings, ShieldCheck, ScrollText, Server, LogOut, Menu, Plus, Search, KeyRound, Rss, X, FileText, Globe, MessageSquarePlus, FileSignature, LifeBuoy, Lock, Music, CreditCard,
} from 'lucide-react';
import { api, auth, DEALER_PORTAL_URL } from '@/lib/api';
import { useSession } from '@/lib/session';
import { canOpen } from '@/lib/platform-access';
import { Loading, cx } from './ui';

const NAV: { title: string; items: { href: string; label: string; icon: React.ElementType; badge?: 'designRequests' | 'supportMessages' | 'themePayments' }[] }[] = [
  {
    title: 'Monitor',
    items: [
      { href: '/platform', label: 'Overview', icon: Gauge },
      { href: '/platform/dealers', label: 'Dealerships', icon: Building2 },
      { href: '/platform/accounts', label: 'Dealer accounts', icon: Users },
      { href: '/platform/inventory', label: 'Inventory', icon: Car },
      { href: '/platform/leads', label: 'Leads & inquiries', icon: Inbox },
      { href: '/platform/payments', label: 'Payments', icon: CreditCard },
      { href: '/platform/visitors', label: 'Visitor Intelligence', icon: Activity },
      { href: '/platform/support-messages', label: 'Support messages', icon: LifeBuoy, badge: 'supportMessages' },
      { href: '/platform/design-requests', label: 'Design & SEO requests', icon: MessageSquarePlus, badge: 'designRequests' },
      { href: '/platform/cargurus', label: 'CarGurus audit', icon: Rss },
    ],
  },
  {
    title: 'Control',
    items: [
      { href: '/platform/themes', label: 'Themes & releases', icon: Palette, badge: 'themePayments' },
      { href: '/platform/pages', label: 'Pages & Site Content', icon: FileText },
      { href: '/platform/seo', label: 'SEO & URLs', icon: Globe },
      { href: '/platform/state-forms', label: 'State forms (VSA 17A)', icon: FileSignature },
      { href: '/platform/walkaround-music', label: 'Walkaround music', icon: Music },
      { href: '/platform/features', label: 'Feature flags', icon: ToggleRight },
      { href: '/platform/settings', label: 'Platform settings', icon: Settings },
    ],
  },
  {
    title: 'Access',
    items: [
      { href: '/platform/team', label: 'Team & permissions', icon: ShieldCheck },
      { href: '/platform/activity', label: 'Activity log', icon: ScrollText },
      { href: '/platform/system', label: 'System', icon: Server },
    ],
  },
];

function Jump() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ id: string; name: string; domain: string }[]>([]);
  const router = useRouter();
  const t = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(t.current);
    if (!q.trim()) return setRes([]);
    t.current = setTimeout(() => api(`/platform/jump?q=${encodeURIComponent(q)}`).then(setRes).catch(() => {}), 200);
  }, [q]);
  return (
    <div className="relative hidden w-72 md:block">
      <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Jump to a dealership…"
        className="w-full rounded-lg border border-slate-700 bg-slate-800 py-2 pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
      />
      {res.length > 0 && (
        <div className="absolute z-40 mt-1 w-full overflow-hidden rounded-lg border border-slate-700 bg-slate-800 shadow-xl">
          {res.map((r) => (
            <button
              key={r.id}
              onClick={() => {
                setQ('');
                router.push(`/platform/dealers/${r.id}`);
              }}
              className="block w-full px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-700"
            >
              {r.name} <span className="text-xs text-slate-500">{r.domain}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A sidebar count (NEW design requests, unread support messages): refreshed every minute, when the tab regains focus
 * and at once after an update (the page fires `event`).
 */
function useCountBadge(enabled: boolean, path: string, event: string, pick: (r: Record<string, unknown>) => number) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let busy = false; // one request at a time
    let last = 0;
    // force = after an update on the Design requests page; otherwise only when the tab is visible and not more
    // often than every 15 s (focus / visibility events can fire in bursts)
    const load = (force = false) => {
      if (busy || document.visibilityState !== 'visible') return;
      if (!force && Date.now() - last < 15_000) return;
      busy = true;
      last = Date.now();
      api<Record<string, unknown>>(path)
        .then((r) => alive && setN(pick(r) || 0))
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    };
    const onFocus = () => load();
    const onUpdate = () => load(true);
    load(true);
    const t = setInterval(() => load(), 60_000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener(event, onUpdate);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener(event, onUpdate);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, path, event]);
  return n;
}

/** a restricted team member opened a page their account has no access to (e.g. a typed or bookmarked address) */
function AccessRestricted({ home }: { home: string }) {
  return (
    <div className="mx-auto mt-10 max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-amber-600">
        <Lock className="h-6 w-6" />
      </div>
      <h1 className="mt-4 text-lg font-bold text-slate-900">Access restricted</h1>
      <p className="mt-1.5 text-sm text-slate-500">Your Platform Admin account does not include this section. Ask a Super Admin if you need access.</p>
      <Link href={home} className="mt-5 inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
        Go to my first section
      </Link>
    </div>
  );
}

export function PlatformShell({ children }: { children: React.ReactNode }) {
  const { me, loading, logout, canPlatform, canDealership } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const isOwner = !loading && me?.user.kind === 'owner';
  // Teams & Permissions: only the counts this login may read
  const newDesignRequests = useCountBadge(isOwner && canPlatform('themes_feeds_integrations'), '/platform/design-requests/count', 'pa:design-requests', (r) => (Number(r.new) || 0) + (Number(r.unread) || 0));
  const unreadSupport = useCountBadge(isOwner && canPlatform('support_messages'), '/platform/support-messages/count', 'pa:support-messages', (r) => Number(r.unread) || 0);
  const zellePayments = useCountBadge(isOwner && canPlatform('billing_manage'), '/platform/theme-payments/count', 'pa:theme-payments', (r) => Number(r.pending) || 0);
  // the sidebar without the sections this login has no access to
  const nav = isOwner
    ? NAV.map((g) => ({ ...g, items: g.items.filter((i) => canOpen(me!.user, i.href)) })).filter((g) => g.items.length)
    : [];
  const home = nav[0]?.items[0]?.href || '/platform/account';
  const routeOk = isOwner && canOpen(me!.user, pathname);
  const isSuper = me?.user.platformRole !== 'MEMBER';

  useEffect(() => {
    if (loading) return;
    if (!me) router.replace('/login');
    else if (me.user.kind !== 'owner') {
      // dealer logins use the separate Dealership Portal app
      auth.clear();
      window.location.href = DEALER_PORTAL_URL;
    }
    else auth.setSupportTenant('');
  }, [me, loading, router]);
  // a member without the Overview lands on their first section
  useEffect(() => {
    if (isOwner && pathname === '/platform' && !routeOk) router.replace(home);
  }, [isOwner, pathname, routeOk, home, router]);
  useEffect(() => setOpen(false), [pathname]);

  if (loading || !me || me.user.kind !== 'owner') return <Loading />;
  const isActive = (h: string) => (h === '/platform' ? pathname === h : pathname.startsWith(h));

  const sidebar = (
    <aside className="flex h-full w-64 flex-col border-r border-slate-800 bg-slate-950 text-slate-300">
      <div className="flex items-center gap-3 px-5 py-5">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 font-heading text-sm font-extrabold text-white">AGS</div>
        <div>
          <div className="font-heading text-sm font-bold text-white">Platform Admin</div>
          <div className="text-[11px] text-slate-500">Appalachian Growth Solutions</div>
        </div>
      </div>
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        {nav.map((g) => (
          <div key={g.title}>
            <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-600">{g.title}</div>
            {g.items.map((i) => (
              <Link
                key={i.href}
                href={i.href}
                className={cx('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium', isActive(i.href) ? 'bg-slate-800 text-white' : 'hover:bg-slate-900 hover:text-white')}
              >
                <i.icon className="h-4 w-4" /> <span className="flex-1">{i.label}</span>
                {i.badge === 'supportMessages' && unreadSupport > 0 && (
                  <span title={`${unreadSupport} unread`} className="min-w-[1.25rem] rounded-full bg-red-600 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white">
                    {unreadSupport > 99 ? '99+' : unreadSupport}
                  </span>
                )}
                {i.badge === 'themePayments' && zellePayments > 0 && (
                  <span title={`${zellePayments} Zelle payment${zellePayments === 1 ? '' : 's'} to check`} className="min-w-[1.25rem] rounded-full bg-red-600 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white">
                    {zellePayments > 99 ? '99+' : zellePayments}
                  </span>
                )}
                {i.badge === 'designRequests' && newDesignRequests > 0 && (
                  <span title={`${newDesignRequests} new requests and unread messages`} className="min-w-[1.25rem] rounded-full bg-blue-600 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white">
                    {newDesignRequests > 99 ? '99+' : newDesignRequests}
                  </span>
                )}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="flex items-center gap-2 border-t border-slate-800 p-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-700 text-xs font-bold text-white">
          {(me.user.name || me.user.login || '?')
            .split(/[\s@.]+/)
            .filter(Boolean)
            .slice(0, 2)
            .map((w) => w.charAt(0).toUpperCase())
            .join('')}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-white">{me.user.name || me.user.login}</div>
          <div className="truncate text-[10px] text-slate-500" title={(me.user.allowedDealerships || []).map((d) => d.name).join(', ')}>
            {isSuper ? 'Super Admin' : 'Team member'}
            {/* a login limited to some dealerships says which */}
            {!isSuper && me.user.dealerAccessMode === 'SELECTED' &&
              ` · ${(me.user.allowedDealerships || []).length === 1 ? me.user.allowedDealerships![0].name : `${(me.user.allowedDealerships || []).length} dealerships`}`}
          </div>
        </div>
        <Link href="/platform/account" title="Password" className="p-1 text-slate-500 hover:text-white">
          <KeyRound className="h-4 w-4" />
        </Link>
        <button onClick={logout} title="Log out" className="p-1 text-slate-500 hover:text-white">
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </aside>
  );

  return (
    <div className="flex min-h-screen bg-slate-100">
      <div className="fixed inset-y-0 left-0 z-30 hidden lg:block">{sidebar}</div>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} />
          <div className="relative h-full w-64">{sidebar}</div>
          <button className="absolute left-[16.5rem] top-4 text-white" onClick={() => setOpen(false)}>
            <X />
          </button>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 bg-slate-900 px-4 py-3 sm:px-8">
          <button onClick={() => setOpen(true)} className="text-white lg:hidden" aria-label="Menu">
            <Menu className="h-5 w-5" />
          </button>
          <div className="text-sm text-slate-400">{pathname.replace('/platform', 'Platform') || 'Platform'}</div>
          {canPlatform('tenants_manage') && (
            <div className="flex items-center gap-3">
              {/* the search only finds the dealerships this login may open (filtered by the server) */}
              <Jump />
              {canDealership() && (
                <Link href="/platform/dealers/new" className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700">
                  <Plus className="h-4 w-4" /> Add dealership
                </Link>
              )}
            </div>
          )}
        </header>
        <main className={cx('mx-auto w-full flex-1', /^\/platform\/pages\/[^/]+$/.test(pathname) ? 'max-w-none' : 'max-w-7xl px-4 py-6 sm:px-8 sm:py-8')}>
          {routeOk ? children : pathname === '/platform' ? <Loading /> : <AccessRestricted home={home} />}
        </main>
      </div>
    </div>
  );
}
