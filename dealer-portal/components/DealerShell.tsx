'use client';

import Link from 'next/link';
import { createContext, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  House, Handshake, Store, Palette, FileText, Car, Newspaper, Mail, Users, ExternalLink, LogOut, Menu, Plus, KeyRound, ShieldAlert, X, Check, Bell, FileSignature, ChevronDown, ChevronsUpDown, Settings, Megaphone, SearchCheck,
} from 'lucide-react';
import { api, auth, mediaUrl, siteUrl, PLATFORM_ADMIN_URL } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Loading, cx } from './ui';
import { FbActivityBar } from './fb/FbActivityBar';
import { CommandBar } from './CommandBar';
import { AddVehicleChooser } from './AddVehicleChooser';

export interface DealerTenant {
  id: string;
  name: string;
  logo: string;
  dealerCode: string;
  domains: string[];
  siteUrl: string;
  features: Record<string, boolean>;
}

const TenantCtx = createContext<{ tenant: DealerTenant | null; support: boolean; refreshTenant: () => void }>({ tenant: null, support: false, refreshTenant: () => {} });
export const useTenant = () => useContext(TenantCtx);

/** one row of the account menu */
const MENU_ITEM =
  'flex w-full items-center gap-3 px-3.5 py-2 text-left text-sm font-medium text-[#0F172A] outline-none transition hover:bg-[#F1F5F9] focus-visible:bg-[#F1F5F9]';

/** the count next to a sidebar item (Inventory, Leads & Inquiries, unread replies) */
const BADGE = 'shrink-0 rounded-full bg-[#1E293B] px-2 py-px text-xs font-semibold text-[#CBD5E1]';

/** `soon`: a placeholder shown greyed out (not a link), e.g. "+ Add Future Platforms" */
type SubItem = { href: string; label: string; feature?: string; soon?: boolean; badge?: number };
/**
 * A sidebar item. With `sub` it is a dropdown (chevron; open by default on any of its pages, toggled on click).
 * `group: true` = the row itself only opens / closes the dropdown (Themes & Design, FB Poster); otherwise the row
 * is still a link (Inventory, Website content) and the chevron next to it opens / closes its sub-items.
 */
type Item = { href: string; label: string; icon: React.ElementType; perm: string[]; feature?: string; badge?: number; done?: boolean; sub?: SubItem[]; group?: boolean };

export function DealerShell({ children }: { children: React.ReactNode }) {
  const { me, loading, logout, can } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [tenant, setTenant] = useState<DealerTenant | null>(null);
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  /** vehicles other dealerships recommended that nobody here has opened yet */
  const [recommended, setRecommended] = useState(0);
  // setup ticks next to "Your website" and the number of vehicles for sale (from the Overview numbers)
  const [setup, setSetup] = useState<{ done: Set<string>; forSale: number } | null>(null);
  const support = me?.user.kind === 'owner';

  // the command bar changed something ("portal-data-changed" { areas }): the page showing it loads again, so a
  // Business details form, the inventory or the inquiries show the new values without a manual reload
  const [dataRev, setDataRev] = useState(0);
  useEffect(() => {
    const AREA_PATHS: Record<string, string[]> = {
      inventory: ['/dealer/inventory', '/dealer/vehicles'],
      business: ['/dealer/business', '/dealer/advanced'],
      cargurus: ['/dealer/cargurus', '/dealer/feeds'],
      leads: ['/dealer/leads'],
      facebook: ['/dealer/facebook'],
    };
    const on = (e: Event) => {
      const areas: string[] = (e as CustomEvent<{ areas?: string[] }>).detail?.areas || [];
      const path = window.location.pathname;
      const hit = path === '/dealer' || areas.some((a) => (AREA_PATHS[a] || []).some((p) => path === p || path.startsWith(`${p}/`)));
      if (hit) setDataRev((n) => n + 1);
      if (areas.includes('business')) void loadTenant();
    };
    window.addEventListener('portal-data-changed', on);
    return () => window.removeEventListener('portal-data-changed', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);

  const loadTenant = async () => {
    if (!me) return;
    if (me.user.kind === 'dealer') {
      setTenant(me.tenant);
      return;
    }
    const id = auth.supportTenant();
    if (!id) {
      // a platform owner without a chosen dealership belongs in the Platform Admin
      auth.clear();
      window.location.href = `${PLATFORM_ADMIN_URL}/platform`;
      return;
    }
    const d = await api(`/platform/tenants/${id}`);
    setTenant({
      id: d.tenant.id,
      name: d.settings.name || d.tenant.name,
      logo: d.settings.logo,
      dealerCode: d.tenant.dealerCode,
      domains: d.tenant.domains.map((x: { domain: string }) => x.domain),
      siteUrl: d.settings.siteUrl,
      features: d.features,
    });
  };

  useEffect(() => {
    if (loading) return;
    if (!me) router.replace('/login');
    else void loadTenant();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, loading]);

  useEffect(() => {
    if (tenant && can('leads')) api('/dealer/leads?pageSize=1').then((r) => setUnread(r.unread)).catch(() => {});
  }, [tenant, pathname, can]);

  useEffect(() => {
    if (!tenant || !can('inventory')) return;
    const load = () => api('/dealer/recommendations/count').then((r) => setRecommended(r.pending)).catch(() => {});
    void load();
    window.addEventListener('recommendations-changed', load);
    return () => window.removeEventListener('recommendations-changed', load);
  }, [tenant, pathname, can]);

  // unread replies of the platform team on Add Pages / Build Your Own Theme / SEO Services requests
  const [replies, setReplies] = useState({ ADD_PAGE: 0, CUSTOM_THEME: 0, SEO: 0 });
  useEffect(() => {
    if (!tenant || !can('design')) return;
    let alive = true;
    const load = () => {
      if (document.visibilityState === 'visible') api('/dealer/design-requests/unread').then((r) => alive && setReplies(r)).catch(() => {});
    };
    load();
    const timer = setInterval(load, 60_000);
    window.addEventListener('pa:design-requests', load);
    document.addEventListener('visibilitychange', load);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('pa:design-requests', load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [tenant, pathname, can]);

  // a recommendation opened from an e-mail while signed out: the login page brings the dealer back to it
  useEffect(() => {
    const { pathname: p, search } = window.location;
    if (p === '/dealer/recommendations' && search && !me) sessionStorage.setItem('dp_next', p + search);
    else if (me) sessionStorage.removeItem('dp_next');
  }, [me]);

  useEffect(() => setOpen(false), [pathname]);

  // the account menu (avatar at the bottom of the sidebar): closes on a new page, an outside click or Escape
  const [userMenu, setUserMenu] = useState(false);
  /** the sidebar is drawn twice (desktop + phone drawer): the copy of an element that is on screen */
  const onScreen = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel)).find((el) => el.offsetParent !== null) || null;
  useEffect(() => setUserMenu(false), [pathname]);
  useEffect(() => {
    if (!userMenu) return;
    const outside = (e: MouseEvent | TouchEvent) => {
      if (!(e.target as Element | null)?.closest?.('[data-user-menu]')) setUserMenu(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setUserMenu(false);
      onScreen('[data-user-menu] > button[aria-haspopup]')?.focus();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('touchstart', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('touchstart', outside);
      document.removeEventListener('keydown', key);
    };
  }, [userMenu]);

  // dropdowns opened / closed by hand; on every new page they go back to the default (the one holding the page is open)
  const [openMenus, setOpenMenus] = useState<Record<string, boolean>>({});
  useEffect(() => setOpenMenus({}), [pathname]);

  const onOverview = pathname === '/dealer';
  useEffect(() => {
    if (!tenant || !can('dashboard')) return;
    api('/dealer/dashboard')
      .then((d) => setSetup({ done: new Set((d.checklist || []).filter((c: { done: boolean }) => c.done).map((c: { id: string }) => c.id)), forSale: d.vehicles?.published ?? 0 }))
      .catch(() => {});
  }, [tenant, onOverview, can]);

  if (loading || !me || !tenant) return <Loading />;

  const done = (...ids: string[]) => !!setup && ids.every((id) => setup.done.has(id));
  // one list, in the order dealers use it most (thin lines between the groups, no headings)
  const groups: { title?: string; items: Item[] }[] = [
    { items: [{ href: '/dealer', label: 'Home', icon: House, perm: ['dashboard'] }] },
    {
      items: [
        {
          href: '/dealer/inventory',
          label: 'Inventory',
          icon: Car,
          perm: ['inventory'],
          badge: setup?.forSale,
          sub: [
            { href: tenant.features.ai !== false ? '/dealer/inventory/ai' : '/dealer/inventory/ai?mode=manual', label: 'AI listing & VIN decoder' },
            { href: '/dealer/inventory/import', label: 'Import vehicles' },
          ],
        },
        { href: '/dealer/leads', label: 'Leads & Inquiries', icon: Mail, perm: ['leads'], badge: unread },
        { href: '/dealer/recommendations', label: 'Recommendations', icon: Handshake, perm: ['inventory'], badge: recommended },
        {
          href: '/dealer/design',
          label: 'Themes & Designs',
          icon: Palette,
          perm: ['design'],
          done: done('design'),
          group: true,
          sub: [
            { href: '/dealer/design', label: 'Design & Colors' },
            { href: '/dealer/design/pages', label: 'Add Pages', badge: replies.ADD_PAGE },
            { href: '/dealer/design/custom', label: 'Build Your Own Theme', badge: replies.CUSTOM_THEME },
          ],
        },
        {
          // where the vehicles are advertised; more platforms are added here later
          href: '/dealer/marketing',
          label: 'Marketing',
          icon: Megaphone,
          perm: ['inventory'],
          group: true,
          sub: [
            { href: '/dealer/cargurus', label: 'CarGurus', feature: 'cargurus' },
            { href: '/dealer/facebook', label: 'Facebook', feature: 'facebook' },
            { href: '#future-platforms', label: '+ Add Future Platforms', soon: true },
          ],
        },
        { href: '/dealer/seo', label: 'SEO Services', icon: SearchCheck, perm: ['design'], badge: replies.SEO },
        { href: '/dealer/deals', label: 'Deals & Bill of Sale', icon: FileSignature, perm: ['inventory'] },
      ],
    },
    {
      items: [
        {
          href: '/dealer/content',
          label: 'Website Content',
          icon: FileText,
          perm: ['content'],
          done: done('content'),
          sub: [{ href: '/dealer/content/branding', label: 'Photo branding' }],
        },
        { href: '/dealer/business', label: 'Business Details', icon: Store, perm: ['business'], done: done('business', 'logo', 'hours') },
        { href: '/dealer/blog', label: 'Blog & News', icon: Newspaper, perm: ['blog'], feature: 'blog' },
      ],
    },
    {
      items: [{ href: '/dealer/team', label: 'Team & Permissions', icon: Users, perm: ['users'] }],
    },
  ];
  const visible = groups
    .map((g) => ({
      ...g,
      items: g.items.filter(
        (i) =>
          can(...i.perm) &&
          (!i.feature || tenant.features[i.feature] !== false) &&
          // a dropdown with nothing usable in it (e.g. Marketing with CarGurus and Facebook both switched off) is hidden
          (!i.group || !i.sub || i.sub.some((s) => !s.soon && (!s.feature || tenant.features[s.feature] !== false))),
      ),
    }))
    .filter((g) => g.items.length);
  // the command bar opens and explains the pages of this menu: a new item above is known there at once
  const pages = [
    ...visible.flatMap((g) => g.items.flatMap((i) => [...(i.group ? [] : [{ href: i.href, label: i.label }]), ...(i.sub || []).filter((s) => !s.soon && (!s.feature || tenant.features[s.feature] !== false)).map((s) => ({ href: s.href, label: s.label }))])),
    ...(can('inventory') ? [{ href: '/dealer/inventory/new', label: 'Add vehicle' }] : []),
    ...(can('inventory') && tenant.features.facebook !== false ? [{ href: '/dealer/facebook/marketplace', label: 'Facebook Marketplace' }] : []),
    ...(support ? [] : [{ href: '/dealer/account', label: 'Change Password' }]),
  ];
  // editors with a live website preview use the full width
  const wide = pathname.startsWith('/dealer/content') || (pathname.startsWith('/dealer/design') && !/^\/dealer\/design\/(pages|custom)/.test(pathname));
  const isActive = (href: string) => (href === '/dealer' ? pathname === '/dealer' : pathname.startsWith(href));
  /** a path is on a page (that page or one under it; ?query is ignored) */
  const onPage = (href: string) => {
    const p = href.split('?')[0];
    return pathname === p || pathname.startsWith(`${p}/`);
  };
  /** the sub-item of a dropdown that is the current page: the most specific match (Design & Colors vs Add Pages) */
  const activeSub = (i: Item) => {
    const hits = (i.sub || []).filter((s) => !s.soon && onPage(s.href)).sort((a, b) => b.href.length - a.href.length);
    return hits[0]?.href ?? null;
  };
  const menuOpen = (i: Item) => openMenus[i.label] ?? !!(activeSub(i) || (i.group && onPage(i.href)));
  const toggleMenu = (i: Item) => setOpenMenus((m) => ({ ...m, [i.label]: !menuOpen(i) }));
  const initials = (me.user.name || me.user.login).split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();

  const exitSupport = () => {
    // leave support mode: forget the owner login in this app and go back to the Platform Admin
    auth.clear();
    window.location.href = `${PLATFORM_ADMIN_URL}/platform/dealers/${tenant.id}`;
  };

  const sidebar = (
    <aside className="flex h-full w-full flex-col gap-5 border-r border-[#1E293B] bg-[#0F172A] px-3.5 py-5 text-[#CBD5E1]">
      <div className="flex items-center gap-3 px-1.5">
        {tenant.logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={mediaUrl(tenant.logo)} alt="" className="h-10 w-10 shrink-0 rounded-[10px] bg-white object-contain p-1" />
        ) : (
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[#2563EB] text-white">
            <Car className="h-[22px] w-[22px]" />
          </div>
        )}
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-base font-bold text-white">{tenant.name}</span>
          <span className="text-xs text-[#94A3B8]">Dealer Portal</span>
          <a
            href={siteUrl(tenant)}
            target="_blank"
            rel="noreferrer"
            className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-full text-xs font-semibold text-[#93C5FD] transition hover:text-white"
          >
            <span className="relative flex h-2 w-2" aria-hidden>
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#22C55E] opacity-60 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[#22C55E]" />
            </span>
            View Live Website
            <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        </div>
      </div>

      {can('inventory') && (
        <Link
          href="/dealer/inventory/new"
          className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 text-sm font-semibold text-white transition hover:brightness-110"
        >
          <Plus className="h-[18px] w-[18px]" /> Add vehicle
        </Link>
      )}

      <nav aria-label="Main" className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
        {visible.map((g, gi) => (
          // one list: no section headings, only a thin line between the groups
          <div key={gi} className={cx('flex flex-col gap-0.5', gi > 0 && 'border-t border-[#1E293B] pt-3')}>
            {g.items.map((i) => {
              const subs = (i.sub || []).filter((s) => !s.feature || tenant.features[s.feature] !== false);
              const cur = subs.length ? activeSub({ ...i, sub: subs }) : null;
              const isOpen = subs.length ? menuOpen(i) : false;
              // a closed dropdown holding the current page is highlighted itself; an open one highlights the sub-item
              const active = cur ? !isOpen : i.group ? false : isActive(i.href);
              const rowCls = cx(
                'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-[9px] text-left text-sm transition',
                active ? 'bg-[#1E3A8A] font-semibold text-white' : 'font-medium text-[#CBD5E1] hover:bg-[#1E293B]',
              );
              const inner = (
                <>
                  <i.icon className="h-[18px] w-[18px] shrink-0" strokeWidth={1.8} />
                  <span className="min-w-0 flex-1 truncate" title={i.label}>
                    {i.label}
                  </span>
                  {/* the "done" tick (set-up checklist); left out on dropdown rows, where the chevron needs the room */}
                  {i.done && !(i.group && subs.length) && <Check className="h-4 w-4 shrink-0 text-[#22C55E]" strokeWidth={2.4} aria-label="Complete" />}
                  {/* a closed dropdown shows the badges of its sub-items added up */}
                  {!isOpen && subs.some((s) => s.badge) && <span className={BADGE}>{subs.reduce((n, s) => n + (s.badge || 0), 0)}</span>}
                  {!!i.badge && <span className={BADGE}>{i.badge}</span>}
                </>
              );
              const chevron = <ChevronDown className={cx('h-4 w-4 shrink-0 text-[#94A3B8] transition-transform duration-200', isOpen && 'rotate-180')} aria-hidden />;
              const menuId = `nav-sub-${i.label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
              return (
                <div key={i.href + i.label} className="flex flex-col gap-0.5">
                  {i.group && subs.length ? (
                    // the row only opens / closes the dropdown
                    <button type="button" onClick={() => toggleMenu(i)} aria-expanded={isOpen} aria-controls={menuId} className={rowCls}>
                      {inner}
                      {chevron}
                    </button>
                  ) : (
                    <div className="flex items-center gap-0.5">
                      <Link href={i.href} aria-current={active ? 'page' : undefined} className={rowCls}>
                        {inner}
                      </Link>
                      {subs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => toggleMenu(i)}
                          aria-expanded={isOpen}
                          aria-controls={menuId}
                          aria-label={`${isOpen ? 'Hide' : 'Show'} more ${i.label} options`}
                          title={`${isOpen ? 'Hide' : 'Show'} more ${i.label} options`}
                          className="flex h-9 w-7 shrink-0 items-center justify-center rounded-lg hover:bg-[#1E293B]"
                        >
                          {chevron}
                        </button>
                      )}
                    </div>
                  )}
                  {/* sub-items (smoothly opening / closing; links stay out of the tab order while closed) */}
                  {subs.length > 0 && (
                    <div
                      id={menuId}
                      className={cx('grid transition-[grid-template-rows,opacity] duration-200 ease-out', isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}
                    >
                      <div className="flex min-h-0 flex-col gap-0.5 overflow-hidden">
                        {subs.map((s) => {
                          const on = cur === s.href;
                          if (s.soon) {
                            // placeholder: not a link, clearly "coming soon"
                            return (
                              <span
                                key={s.href}
                                aria-disabled="true"
                                aria-hidden={isOpen ? undefined : true}
                                title="More platforms are coming soon"
                                className="ml-[26px] flex cursor-default items-center gap-2 rounded-lg border-l border-[#334155] py-1.5 pl-3 pr-2 text-[13px] italic text-[#64748B]"
                              >
                                <span className="truncate">{s.label}</span>
                              </span>
                            );
                          }
                          return (
                            <Link
                              key={s.href}
                              href={s.href}
                              tabIndex={isOpen ? undefined : -1}
                              aria-hidden={isOpen ? undefined : true}
                              aria-current={on ? 'page' : undefined}
                              title={s.label}
                              className={cx(
                                'ml-[26px] flex items-center gap-2 rounded-lg border-l border-[#334155] py-1.5 pl-3 pr-2 text-[13px] transition',
                                on ? 'border-l-[#93C5FD] bg-[#1E293B] font-semibold text-white' : 'text-[#94A3B8] hover:bg-[#1E293B] hover:text-[#E2E8F0]',
                              )}
                            >
                              <span className="min-w-0 flex-1 truncate">{s.label}</span>
                              {!!s.badge && (
                                <span className={cx(BADGE, on && 'bg-[#334155]')} title={`${s.badge} unread ${s.badge === 1 ? 'reply' : 'replies'}`}>
                                  {s.badge}
                                </span>
                              )}
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </nav>

      {/* account: the whole footer opens a small menu (website, profile, settings, password, sign out) */}
      <div className="relative border-t border-[#1E293B] pt-3" data-user-menu>
        {userMenu && (
          <div
            role="menu"
            aria-label="Account"
            className="absolute bottom-full left-0 right-0 z-50 mb-2 flex flex-col overflow-hidden rounded-xl border border-[#E5E9F0] bg-white py-1.5 text-sm text-[#0F172A] shadow-[0_18px_40px_rgba(2,6,23,0.35)]"
            onKeyDown={(e) => {
              // ↑ / ↓ move between the items
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
              e.preventDefault();
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
              const i = items.indexOf(document.activeElement as HTMLElement);
              items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
            }}
          >
            <div className="px-3.5 pb-2 pt-1.5">
              <div className="truncate font-semibold">{me.user.name || me.user.login}</div>
              <div className="truncate text-xs text-[#64748B]">{tenant.name}</div>
            </div>
            <div className="my-1 h-px bg-[#E5E9F0]" />
            <a role="menuitem" href={siteUrl(tenant)} target="_blank" rel="noreferrer" className={MENU_ITEM}>
              <span className="flex h-[18px] w-[18px] items-center justify-center" aria-hidden>
                <span className="h-2 w-2 rounded-full bg-[#22C55E] shadow-[0_0_0_3px_rgba(34,197,94,0.2)]" />
              </span>
              <span className="flex-1">View Live Website</span>
              <ExternalLink className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden />
            </a>
            <div className="my-1 h-px bg-[#E5E9F0]" />
            {can('business') && (
              <Link role="menuitem" href="/dealer/business" className={MENU_ITEM}>
                <Store className="h-[18px] w-[18px] text-[#64748B]" strokeWidth={1.8} aria-hidden /> Business Profile
              </Link>
            )}
            {can('users') && (
              <Link role="menuitem" href="/dealer/team" className={MENU_ITEM}>
                <Settings className="h-[18px] w-[18px] text-[#64748B]" strokeWidth={1.8} aria-hidden /> Account Settings
              </Link>
            )}
            {!support && (
              <Link role="menuitem" href="/dealer/account" className={MENU_ITEM}>
                <KeyRound className="h-[18px] w-[18px] text-[#64748B]" strokeWidth={1.8} aria-hidden /> Change Password
              </Link>
            )}
            <div className="my-1 h-px bg-[#E5E9F0]" />
            <button role="menuitem" type="button" onClick={logout} className={cx(MENU_ITEM, 'text-[#B91C1C] hover:bg-[#FEF2F2] hover:text-[#B91C1C] focus-visible:bg-[#FEF2F2]')}>
              <LogOut className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden /> Sign Out
            </button>
          </div>
        )}
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={userMenu}
          onClick={() => {
            setUserMenu((o) => !o);
            // put the keyboard on the first item once the menu is open
            setTimeout(() => onScreen('[data-user-menu] [role="menuitem"]')?.focus({ preventScroll: true }), 0);
          }}
          className={cx(
            'flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition hover:bg-[#1E293B]',
            userMenu && 'bg-[#1E293B]',
          )}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#2563EB] text-sm font-bold text-white">{initials}</span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-semibold text-white">{me.user.name || me.user.login}</span>
            <span className="truncate text-xs text-[#94A3B8]">{support ? 'Platform owner' : me.catalog.roles[me.user.role]?.label || me.user.role}</span>
          </span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 text-[#94A3B8]" aria-hidden />
        </button>
      </div>
    </aside>
  );

  return (
    <TenantCtx.Provider value={{ tenant, support, refreshTenant: () => void loadTenant() }}>
      <AddVehicleChooser />
      <div className="flex min-h-screen">
        <div className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{sidebar}</div>
        {open && (
          <div className="fixed inset-0 z-40 lg:hidden">
            <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
            {/* phones: a little wider than the desktop sidebar so every label shows in full */}
            <div className="relative h-full w-72 max-w-[82vw]">{sidebar}</div>
            <button aria-label="Close menu" className="absolute left-[min(18.5rem,calc(82vw+0.5rem))] top-4 text-white" onClick={() => setOpen(false)}>
              <X />
            </button>
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
          {support && (
            <div className="flex items-center justify-between gap-3 bg-amber-400 px-5 py-2 text-sm font-semibold text-amber-950">
              <span className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4" /> Support mode — you are working inside {tenant.name} as the platform owner.
              </span>
              <button onClick={exitSupport} className="rounded-md bg-amber-950/10 px-3 py-1 text-xs hover:bg-amber-950/20">
                Back to Platform Admin
              </button>
            </div>
          )}
          <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 lg:hidden">
            <button onClick={() => setOpen(true)} aria-label="Menu">
              <Menu className="h-5 w-5" />
            </button>
            <span className="font-heading text-sm font-bold">{tenant.name}</span>
            {can('inventory') ? (
              <Link href="/dealer/inventory/new" className="rounded-lg bg-emerald-500 p-1.5 text-white">
                <Plus className="h-4 w-4" />
              </Link>
            ) : (
              <span />
            )}
          </header>
          {/* top bar on every page: the "Just tell it" AI command bar (also searches the inventory) + new inquiries */}
          {(can('inventory') || can('leads')) && (
          <header className="relative z-30 flex flex-wrap items-center gap-3 border-b border-[#E5E9F0] bg-white px-4 py-3 sm:px-7 lg:gap-4 lg:py-3.5">
            {(can('inventory') || can('leads') || can('business') || can('settings')) && <CommandBar enabled={tenant.features.ai !== false} pages={pages} />}
            <div className="ml-auto hidden items-center gap-2 lg:flex">
              {can('leads') && (
                <Link
                  href="/dealer/leads"
                  aria-label={unread ? `Inquiries, ${unread} new` : 'Inquiries'}
                  title={unread ? `${unread} new ${unread === 1 ? 'inquiry' : 'inquiries'}` : 'Inquiries'}
                  className="relative flex h-11 w-11 items-center justify-center rounded-[10px] border border-[#E5E9F0] bg-white text-[#0F172A] hover:bg-[#F8FAFC]"
                >
                  <Bell className="h-5 w-5" strokeWidth={1.8} />
                  {!!unread && <span className="absolute right-2.5 top-2 h-2 w-2 rounded-full border-2 border-white bg-[#2563EB]" />}
                </Link>
              )}
            </div>
          </header>
          )}
          {/* Facebook posting / Marketplace progress, on every page until it is done */}
          <FbActivityBar enabled={tenant.features.facebook !== false && can('inventory')} />
          <main className={cx('w-full flex-1 px-4 py-6 sm:px-7', wide ? 'max-w-none sm:py-6' : 'max-w-[1240px] sm:py-7')}>
            <div key={dataRev} className="contents">
              {children}
            </div>
          </main>
        </div>
      </div>
    </TenantCtx.Provider>
  );
}
