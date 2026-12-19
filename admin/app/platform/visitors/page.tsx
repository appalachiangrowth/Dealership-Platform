'use client';

/**
 * Platform Admin › Visitor Intelligence — who visits the dealer websites and what they do
 * (backend /platform/visitors/overview, /people, /journey; data from the websites' activity tracker).
 *
 * Every period is made of whole calendar days, 12:00 AM → 12:00 AM (platform time zone). Top to bottom:
 *   1. KPI cards — each one is a shortcut that filters the Visitors list below (active card = ringed)
 *   2. Dealership breakdown — one row per dealership, incl. call clicks
 *   3. Top viewed vehicles (→ "View more": /platform/visitors/top-vehicles) · Repeat vs new · Visitors by area
 *   4. Visitors — each visitor ONCE: search + All / Repeat / New / High intent, event type, lead status and area
 *      filters; click a visitor to open the Visitor Activity window: full profile + every recorded event
 *      (each click, page, scroll, photo, search, filter, form, call…) grouped by visit, with exact times.
 *
 * Live: the Visitors list (page 1) refreshes every 10 s, an open visitor window every 15 s and the cards every 30 s, quietly in
 * the background (no flicker, an open visitor window stays open) and only while the browser tab is visible; new visitors
 * flash green. The "Live" pill pauses / resumes it. (The websites send visits in small batches every ~9 s.)
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity, ArrowDown, ArrowRight, ArrowUpDown, Car, Clock, Eye, FileText, Flame, Image as ImageIcon, Mail, MapPin, MessageCircle, Monitor,
  MousePointerClick, Phone, RefreshCw, Repeat, Search, Send, SlidersHorizontal, Smartphone, Target, Timer, UserCheck, Users, X,
} from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { api } from '@/lib/api';
import { Card, Empty, ErrorBox, Loading, PageHeader, Select, Spinner, cx } from '@/components/ui';
import { AreaTag, CountryTag, Kpi, PeriodPicker, VehicleThumb, LeadByTags, identityName } from '@/components/VisitorBits';
import { ago, dateTime, money, num } from '@/lib/format';
import {
  DEFAULT_PERIOD, EVENT_FILTERS, LEAD_FILTERS, areaLabel, areaValue, areaValueLabel, countryName, duration, filtersHref, periodDates, periodLabel,
  periodQuery, readUrlFilters, shortVisitor, writeUrlFilters, type Period,
} from '@/lib/visitors';

type Segment = 'all' | 'repeat' | 'new';
type ListFilters = { segment: Segment; highIntent: boolean; area: string; event: string; lead: string };
const NO_LIST_FILTERS: ListFilters = { segment: 'all', highIntent: false, area: '', event: '', lead: '' };
const sameFilters = (a: ListFilters, b: ListFilters) => a.segment === b.segment && a.highIntent === b.highIntent && a.area === b.area && a.event === b.event && a.lead === b.lead;

/* ───────────────────────── KPI cards ───────────────────────── */

/* ───────────────────────── live refresh ───────────────────────── */

const LIST_MS = 10_000;
const JOURNEY_MS = 15_000;
const OVERVIEW_MS = 30_000;

/**
 * Re-loads `path` every `ms` in the background and hands the answer to setData — without the loading state (no
 * flicker, nothing closes). Skipped while the tab is hidden (and caught up as soon as it is visible again); an answer
 * for an old address (filters changed meanwhile) is dropped.
 */
function useLiveRefresh<T>(path: string | null, setData: (d: T) => void, ms: number, on: boolean, onTick?: () => void) {
  useEffect(() => {
    if (!path || !on) return;
    let stopped = false;
    let busy = false;
    const tick = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const d = await api<T>(path);
        if (!stopped) {
          setData(d);
          onTick?.();
        }
      } catch {
        /* a failed background refresh keeps what is shown; the next one tries again */
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void tick(), ms);
    const onVisible = () => !document.hidden && void tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ms, on, setData]);
}

/** "Live" pill: pulsing dot while on; click = pause / resume */
function LivePill({ on, onToggle, updated, note }: { on: boolean; onToggle: () => void; updated: number; note?: string }) {
  const [, force] = useState(0);
  useEffect(() => {
    const t = setInterval(() => force((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);
  const secs = Math.max(0, Math.round((Date.now() - updated) / 1000));
  return (
    <button
      type="button"
      onClick={onToggle}
      title={on ? 'Updates by itself — click to pause' : 'Paused — click to update by itself again'}
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset transition',
        on ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/25 hover:bg-emerald-100' : 'bg-slate-100 text-slate-600 ring-slate-300 hover:bg-slate-200',
      )}
    >
      <span className="relative flex h-2 w-2">
        {on && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />}
        <span className={cx('relative inline-flex h-2 w-2 rounded-full', on ? 'bg-emerald-500' : 'bg-slate-400')} />
      </span>
      {on ? (note ? `Live · ${note}` : `Live · updated ${secs < 5 ? 'just now' : `${secs}s ago`}`) : 'Paused'}
    </button>
  );
}

/* ───────────────────────── Dealership breakdown ───────────────────────── */

function DealerBreakdown({ dealers, label }: { dealers: any[]; label: string }) {
  const th = 'px-3 py-2.5 text-right font-bold';
  const td = 'px-3 py-3 text-right tabular-nums text-slate-700';
  const pill = (n: number, tone: string, Icon?: React.ElementType) =>
    n > 0 ? (
      <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', tone)}>
        {Icon && <Icon className="h-3 w-3" />}
        {num(n)}
      </span>
    ) : (
      <span className="text-slate-400">0</span>
    );
  return (
    <Card title={<>Dealership breakdown <span className="font-medium text-slate-400">· {label}</span></>} pad={false}>
      {!dealers.length ? (
        <Empty title="No visitor activity in this period" desc="Numbers appear once the dealer websites get visits." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[10.5px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 text-left font-bold">Dealership</th>
                <th className={th}>Visitors</th>
                <th className={th} title="Visitors with 2 or more visits">Repeat</th>
                <th className={th}>VDP views</th>
                <th className={th}>Call clicks</th>
                <th className={th}>WhatsApp</th>
                <th className={th}>Directions</th>
                <th className={th} title="Inquiries received (linked to a tracked visit)">Leads</th>
                <th className={cx(th, 'w-[130px]')}>Conversion</th>
                <th className={cx(th, 'pr-4')}>Last activity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dealers.map((d) => (
                <tr key={d.tenantId} className="hover:bg-blue-50/30">
                  <td className="max-w-[220px] px-4 py-3">
                    <Link href={`/platform/dealers/${d.tenantId}`} className="block truncate font-semibold text-slate-900 hover:text-blue-700 hover:underline" title={d.name}>
                      {d.name}
                    </Link>
                    <div className="truncate text-[11px] text-slate-400">{d.dealerSlug}</div>
                  </td>
                  <td className={cx(td, 'font-bold text-blue-700')}>{num(d.visitors)}</td>
                  <td className={td}>{pill(d.repeatVisitors, 'bg-indigo-50 text-indigo-700 ring-indigo-600/20', Repeat)}</td>
                  <td className={cx(td, 'text-cyan-800')}>{num(d.vdpViews)}</td>
                  <td className={td}>{pill(d.callClicks, 'bg-emerald-50 text-emerald-700 ring-emerald-600/20', Phone)}</td>
                  <td className={td}>{pill(d.whatsappClicks, 'bg-emerald-50 text-emerald-700 ring-emerald-600/20', MessageCircle)}</td>
                  <td className={td}>{pill(d.directionsClicks, 'bg-sky-50 text-sky-700 ring-sky-600/20', MapPin)}</td>
                  <td className={td}>
                    {pill(d.leads, 'bg-violet-50 text-violet-700 ring-violet-600/20', Send)}
                    {d.identifiedLeads > 0 && d.identifiedLeads !== d.leads && <span className="text-[11px] text-slate-400"> ({num(d.identifiedLeads)})</span>}
                  </td>
                  <td className={td}>
                    <div className="flex items-center justify-end gap-2">
                      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-rose-100">
                        <span className="block h-full rounded-full bg-gradient-to-r from-rose-400 to-rose-600" style={{ width: `${Math.min(100, d.conversion * 10)}%` }} />
                      </span>
                      <span className="w-11 font-semibold text-slate-900">{d.conversion}%</span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 pr-4 text-right text-xs text-slate-500">{d.lastActive ? ago(d.lastActive) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/* ───────────────────────── Insight cards ───────────────────────── */

function TopVehiclesCard({ items, href }: { items: any[]; href: string }) {
  const max = Math.max(1, ...items.map((v) => v.views));
  return (
    <Card
      className="flex flex-col"
      title={<span className="inline-flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-md bg-cyan-100 text-cyan-700"><Car className="h-3.5 w-3.5" /></span> Top viewed vehicles</span>}
      actions={
        <Link href={href} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-blue-700">
          View more <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      }
    >
      {!items.length ? (
        <p className="text-sm text-slate-500">No vehicle page views in this period.</p>
      ) : (
        <ol className="space-y-3">
          {items.map((v, i) => (
            <li key={v.tenantId + v.vehicleId}>
              <div className="flex items-start gap-3">
                <span className={cx('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold', i === 0 ? 'bg-amber-400 text-white' : i < 3 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600')}>{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-900" title={v.title || v.vehicleId}>{v.title || v.vehicleId}</div>
                  <div className="truncate text-xs text-slate-500">{v.dealerName}</div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-cyan-50">
                    <div className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-blue-500" style={{ width: `${(v.views / max) * 100}%` }} />
                  </div>
                </div>
                <div className="shrink-0 text-right text-xs">
                  <div className="font-bold text-slate-900">{num(v.views)} <span className="font-normal text-slate-400">views</span></div>
                  <div className="text-slate-400">{num(v.visitors)} visitors</div>
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function RepeatCard({ k, repeat, onShow }: { k: any; repeat: any; onShow: (s: Segment) => void }) {
  const total = k.repeatVisitors + k.newVisitors;
  const p = total ? Math.round((k.repeatVisitors / total) * 100) : 0;
  return (
    <Card title={<span className="inline-flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-md bg-indigo-100 text-indigo-700"><Repeat className="h-3.5 w-3.5" /></span> Repeat vs new visitors</span>}>
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={() => onShow('repeat')} className="rounded-xl bg-gradient-to-br from-indigo-50 to-violet-50 p-3 text-left ring-1 ring-inset ring-indigo-200 transition hover:-translate-y-0.5 hover:shadow-sm">
          <div className="text-[11px] font-bold uppercase tracking-wide text-indigo-700">Repeat</div>
          <div className="text-2xl font-extrabold text-indigo-900">{num(k.repeatVisitors)}</div>
          <div className="text-xs text-indigo-700">{k.repeatPct}% · came back</div>
        </button>
        <button type="button" onClick={() => onShow('new')} className="rounded-xl bg-gradient-to-br from-blue-50 to-sky-50 p-3 text-left ring-1 ring-inset ring-blue-200 transition hover:-translate-y-0.5 hover:shadow-sm">
          <div className="text-[11px] font-bold uppercase tracking-wide text-blue-700">New</div>
          <div className="text-2xl font-extrabold text-blue-900">{num(k.newVisitors)}</div>
          <div className="text-xs text-blue-700">first visit</div>
        </button>
      </div>
      <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-blue-200" title={`${p}% repeat`}>
        <div className="h-full bg-gradient-to-r from-indigo-500 to-violet-500" style={{ width: `${p}%` }} />
      </div>
      <div className="mt-4">
        <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">Repeat visitors come back to see</div>
        {!repeat.topVehicles.length ? (
          <p className="text-xs text-slate-400">No vehicle views from repeat visitors in this period.</p>
        ) : (
          <ul className="space-y-1.5">
            {repeat.topVehicles.slice(0, 4).map((v: any) => (
              <li key={v.tenantId + v.vehicleId} className="flex items-center gap-2 text-xs">
                <Flame className="h-3.5 w-3.5 shrink-0 text-orange-500" />
                <span className="min-w-0 flex-1 truncate text-slate-800" title={`${v.title} · ${v.dealerName}`}>
                  {v.title || v.vehicleId} <span className="text-slate-400">· {v.dealerName}</span>
                </span>
                <span className="shrink-0 rounded-full bg-indigo-50 px-1.5 font-semibold text-indigo-700">{num(v.visitors)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

type AreaTab = 'cities' | 'states' | 'countries';
function AreasCard({ areas, active, onPick }: { areas: any; active: string; onPick: (area: string) => void }) {
  const [tab, setTab] = useState<AreaTab>('cities');
  const rows = useMemo(() => {
    const countries: any[] = areas.countries;
    if (tab === 'countries') return countries.map((c) => ({ key: areaValue(c.code), label: countryName(c.code), code: c.code, visitors: c.visitors, vdp: c.vdpViews, pct: c.pct }));
    if (tab === 'states')
      return countries
        .flatMap((c) => c.regions.map((r: any) => ({ key: c.code ? areaValue(c.code, r.name) : 'unknown', label: c.code ? areaLabel({ region: r.name || '(state not known)', country: c.code }) : 'Unknown area', code: c.code, visitors: r.visitors, vdp: r.vdpViews })))
        .sort((a: any, b: any) => b.visitors - a.visitors);
    return areas.cities.map((x: any) => ({
      key: x.country ? areaValue(x.country, x.region, x.city) : 'unknown',
      label: x.country ? areaLabel({ city: x.city, region: x.region, country: x.country }) : 'Unknown area',
      code: x.country,
      visitors: x.visitors,
      vdp: x.vdpViews,
    }));
  }, [areas, tab]);
  const max = Math.max(1, ...rows.map((r: any) => r.visitors));
  return (
    <Card
      title={<span className="inline-flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-md bg-teal-100 text-teal-700"><MapPin className="h-3.5 w-3.5" /></span> Visitors by area</span>}
      actions={
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
          {(['cities', 'states', 'countries'] as AreaTab[]).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)} className={cx('rounded-md px-2 py-1 text-[11px] font-semibold capitalize transition', tab === t ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>
              {t}
            </button>
          ))}
        </div>
      }
    >
      {!rows.length ? (
        <p className="text-sm text-slate-500">No visitors in this period.</p>
      ) : (
        <>
          <ul className="max-h-[248px] space-y-1 overflow-y-auto pr-1">
            {rows.slice(0, 40).map((r: any, i: number) => {
              const on = active === r.key;
              return (
                <li key={`${r.key}|${i}`}>
                  <button
                    type="button"
                    onClick={() => onPick(on ? '' : r.key)}
                    title={on ? 'Showing these visitors — click to clear' : `Show visitors from ${r.label}`}
                    className={cx('w-full rounded-lg px-2 py-1.5 text-left transition', on ? 'bg-teal-50 ring-1 ring-inset ring-teal-300' : 'hover:bg-slate-50')}
                  >
                    <div className="flex items-center gap-2 text-sm">
                      <CountryTag code={r.code} full={false} />
                      <span className={cx('min-w-0 flex-1 truncate', r.code ? 'text-slate-800' : 'text-slate-500')}>{r.label}</span>
                      <span className="shrink-0 text-xs text-slate-400">{num(r.vdp)} VDP</span>
                      <span className="w-9 shrink-0 text-right font-semibold tabular-nums text-teal-800">{num(r.visitors)}</span>
                    </div>
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-100">
                      <div className={cx('h-full rounded-full', r.code ? 'bg-gradient-to-r from-teal-400 to-cyan-500' : 'bg-slate-300')} style={{ width: `${(r.visitors / max) * 100}%` }} />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
          {!areas.tracked && (
            <p className="mt-3 rounded-lg bg-amber-50 p-2 text-[11px] leading-snug text-amber-800">
              Areas show as &quot;Unknown&quot; until new visits come in after the update (database update + IP location lookup on the server).
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/* ───────────────────────── Visitors (one row per visitor) ───────────────────────── */

/* ───────────────────────── Visitor Activity modal ───────────────────────── */

type EvGroup = 'clicks' | 'pages' | 'vehicles' | 'contact' | 'forms' | 'search' | 'other';
const EV: Record<string, { icon: React.ElementType; cls: string; badge: string; group: EvGroup }> = {
  PAGE_VIEW: { icon: Eye, cls: 'bg-slate-100 text-slate-600', badge: 'Page', group: 'pages' },
  SCROLL_DEPTH: { icon: ArrowDown, cls: 'bg-slate-100 text-slate-500', badge: 'Scroll', group: 'pages' },
  TIME_SPENT: { icon: Timer, cls: 'bg-slate-100 text-slate-500', badge: 'Time', group: 'pages' },
  VIEW_VDP: { icon: Car, cls: 'bg-cyan-100 text-cyan-800', badge: 'Vehicle', group: 'vehicles' },
  PHOTO_VIEW: { icon: ImageIcon, cls: 'bg-cyan-50 text-cyan-700', badge: 'Photo', group: 'vehicles' },
  CLICK: { icon: MousePointerClick, cls: 'bg-blue-100 text-blue-700', badge: 'Click', group: 'clicks' },
  CALL_CLICK: { icon: Phone, cls: 'bg-emerald-100 text-emerald-700', badge: 'Call', group: 'contact' },
  WHATSAPP_CLICK: { icon: MessageCircle, cls: 'bg-emerald-100 text-emerald-700', badge: 'WhatsApp', group: 'contact' },
  EMAIL_CLICK: { icon: Mail, cls: 'bg-emerald-100 text-emerald-700', badge: 'Email', group: 'contact' },
  GET_DIRECTIONS: { icon: MapPin, cls: 'bg-sky-100 text-sky-700', badge: 'Directions', group: 'contact' },
  FORM_START: { icon: FileText, cls: 'bg-amber-100 text-amber-700', badge: 'Form', group: 'forms' },
  FORM_SUBMIT: { icon: Send, cls: 'bg-amber-100 text-amber-800', badge: 'Form sent', group: 'forms' },
  LEAD_SUBMITTED: { icon: Send, cls: 'bg-violet-100 text-violet-700', badge: 'Inquiry', group: 'forms' },
  SEARCH: { icon: Search, cls: 'bg-indigo-100 text-indigo-700', badge: 'Search', group: 'search' },
  FILTER: { icon: SlidersHorizontal, cls: 'bg-indigo-50 text-indigo-700', badge: 'Filter', group: 'search' },
};
const EV_OTHER = { icon: Activity, cls: 'bg-slate-100 text-slate-500', badge: 'Event', group: 'other' as EvGroup };
const LOG_TABS: { key: 'all' | EvGroup; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'clicks', label: 'Clicks' },
  { key: 'pages', label: 'Pages' },
  { key: 'vehicles', label: 'Vehicles' },
  { key: 'contact', label: 'Contact' },
  { key: 'forms', label: 'Forms' },
  { key: 'search', label: 'Search & filters' },
];

type LogEvent = { id: string; at: string; visit: number; type: string; pagePath: string | null; vehicleId: string | null; vehicleTitle: string | null; scrollDepth: number | null; durationSec: number | null; detail: string | null; device: string | null };

const humanType = (t: string) => t.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** what happened, in words; `rest` = the part of `detail` not already said in the label */
function describe(e: LogEvent): { label: React.ReactNode; rest: string | null } {
  const d = e.detail || '';
  const q = (s: string) => <b className="font-semibold text-slate-900">“{s}”</b>;
  switch (e.type) {
    case 'PAGE_VIEW':
      return { label: d.startsWith('Referrer: ') ? 'Arrived on the website' : 'Opened a page', rest: d || null };
    case 'VIEW_VDP':
      return { label: <>Viewed <b className="font-semibold text-slate-900">{e.vehicleTitle || 'a vehicle'}</b></>, rest: d || null };
    case 'SCROLL_DEPTH':
      return { label: `Scrolled ${e.scrollDepth ?? '?'}% down the page`, rest: d || null };
    case 'TIME_SPENT':
      return { label: `Spent ${e.durationSec ? duration(e.durationSec) : 'a moment'} on the page`, rest: d || null };
    case 'CLICK': {
      const m = d.match(/^(Link|Button|Tab|Menu|Option|Toggle): ([\s\S]*?)(?: → (.+))?$/);
      if (!m) return { label: d ? <>Clicked {q(d)}</> : 'Clicked', rest: null };
      return { label: <>Clicked {m[1].toLowerCase()} {q(m[2])}</>, rest: m[3] ? `→ ${m[3]}` : null };
    }
    case 'PHOTO_VIEW':
      return d.startsWith('Gallery: ') ? { label: <>Used the photo gallery {q(d.slice(9))}</>, rest: null } : { label: <>Opened photo {q(d.replace(/^Photo: /, '') || 'photo')}</>, rest: null };
    case 'CALL_CLICK':
      return { label: 'Tapped call', rest: d || null };
    case 'WHATSAPP_CLICK':
      return { label: 'Opened WhatsApp', rest: d || null };
    case 'EMAIL_CLICK':
      return { label: 'Clicked to email', rest: d || null };
    case 'GET_DIRECTIONS':
      return { label: 'Asked for directions', rest: d || null };
    case 'FORM_START':
      return { label: 'Started filling in a form', rest: d || null };
    case 'FORM_SUBMIT':
      return { label: <>Submitted {d ? q(d.replace(/^Form: /, '')) : 'a form'}</>, rest: null };
    case 'LEAD_SUBMITTED':
      return { label: 'Sent an inquiry (became a lead)', rest: d || null };
    case 'SEARCH':
      return { label: <>Searched for {q(d || '…')}</>, rest: null };
    case 'FILTER':
      return { label: <>Filtered {q(d || '…')}</>, rest: null };
    default:
      return { label: humanType(e.type), rest: d || null };
  }
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const dayTime = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** an older backend (before the full log) only sends the short timeline */
function eventsOf(data: any): LogEvent[] {
  if (Array.isArray(data?.events)) return data.events;
  let visit = 0;
  return (data?.timeline || []).map((t: any, i: number) => {
    if (t.newVisit || !visit) visit++;
    return { id: String(i), at: t.at, visit, type: t.type, pagePath: t.pagePath ?? null, vehicleId: t.vehicleId ?? null, vehicleTitle: t.vehicleTitle ?? null, scrollDepth: t.scrollDepth ?? null, durationSec: t.durationSec ?? null, detail: t.label ?? null, device: null };
  });
}

function Fact({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 text-xs">
      <span className="shrink-0 text-slate-400">{label}</span>
      <span className={cx('min-w-0 break-words text-right font-medium text-slate-700', mono && 'select-all font-mono text-[11px]')}>{children}</span>
    </div>
  );
}

function VisitorModal({ v, live, onClose, showDealer }: { v: any; live: boolean; onClose: () => void; showDealer: boolean }) {
  const path = `/platform/visitors/journey?tenantId=${encodeURIComponent(v.tenantId)}&visitorId=${encodeURIComponent(v.visitorId)}`;
  const { data, loading, error, reload, setData } = useApi(path);
  const [updated, setUpdated] = useState(() => Date.now());
  useLiveRefresh(path, setData, JOURNEY_MS, live && !!data, () => setUpdated(Date.now()));
  const [tab, setTab] = useState<'all' | EvGroup>('all');
  const [find, setFind] = useState('');
  const [newestFirst, setNewestFirst] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Esc closes; the page behind does not scroll while the modal is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const events = useMemo(() => eventsOf(data), [data]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: events.length };
    for (const e of events) {
      const g = (EV[e.type] || EV_OTHER).group;
      c[g] = (c[g] || 0) + 1;
    }
    return c;
  }, [events]);
  const visits = useMemo(() => {
    const term = find.trim().toLowerCase();
    const shown = events.filter(
      (e) => (tab === 'all' || (EV[e.type] || EV_OTHER).group === tab) &&
        (!term || [e.type, e.detail, e.pagePath, e.vehicleTitle, (EV[e.type] || EV_OTHER).badge].some((x) => x && String(x).toLowerCase().includes(term))),
    );
    const all = new Map<number, LogEvent[]>();
    for (const e of events) all.set(e.visit, [...(all.get(e.visit) || []), e]);
    const out: { n: number; first: LogEvent; last: LogEvent; total: number; list: LogEvent[]; referrer: string | null; entry: string | null }[] = [];
    for (const [n, list] of all) {
      const mine = shown.filter((e) => e.visit === n);
      if (!mine.length) continue;
      const ref = list.find((e) => /^Referrer: /.test(e.detail || ''))?.detail?.slice(10) || null;
      out.push({ n, first: list[0], last: list[list.length - 1], total: list.length, list: newestFirst ? [...mine].reverse() : mine, referrer: ref, entry: list[0].pagePath });
    }
    return newestFirst ? out.reverse() : out;
  }, [events, tab, find, newestFirst]);

  const ident = data?.identity || v.identity || null;
  const known = !!(data?.lead || v.lead || ident);
  const name = identityName(data?.lead, null) || identityName(v.lead, ident) || `Visitor #${shortVisitor(v.visitorId)}`;
  const s = data?.summary;
  const p = data?.profile || {};
  const shownCount = visits.reduce((a, x) => a + x.list.length, 0);
  const Device = (p.device || v.device) === 'desktop' ? Monitor : Smartphone;

  // rendered on <body> so no card / scroll container around the list can clip or offset it
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4" role="dialog" aria-modal="true" aria-label={`Visitor activity — ${name}`}>
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-900/10">
        {/* header */}
        <div className="flex items-start gap-3 border-b border-slate-200 bg-gradient-to-r from-blue-50 via-white to-indigo-50 px-5 py-4">
          <span className={cx('flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-base font-bold', v.linked || known ? 'bg-gradient-to-br from-violet-500 to-indigo-500 text-white' : 'bg-blue-100 text-blue-600')}>
            {known ? (String(name)[0] || '?').toUpperCase() : <Users className="h-5 w-5" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-bold text-slate-900">{name}</h2>
              {(v.linked || data?.lead) && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold uppercase text-violet-700 ring-1 ring-inset ring-violet-600/20">Lead</span>}
              <LeadByTags identity={ident} size="md" />
              {v.highIntent && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-gradient-to-r from-amber-400 to-orange-500 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                  <Flame className="h-3 w-3" /> High intent
                </span>
              )}
              <AreaTag city={p.city ?? v.city} region={p.region ?? v.region} country={p.country ?? v.country} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
              <span>
                Visitor ID <span className="select-all font-mono text-slate-700">{v.visitorId}</span>
              </span>
              {(showDealer || data?.dealerName) && <span>· {data?.dealerName || v.dealerName}</span>}
              {data && (
                <span className="inline-flex items-center gap-1">
                  · {live ? <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" /></span> : null}
                  {live ? `Live · updated ${clock(new Date(updated).toISOString())}` : 'Live updates paused'}
                </span>
              )}
            </div>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* body: one scroll area */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading && !data ? (
            <div className="flex items-center justify-center gap-2 py-24 text-sm text-slate-500"><Spinner className="h-4 w-4" /> Loading activity…</div>
          ) : error ? (
            <div className="p-6"><ErrorBox error={error} retry={reload} /></div>
          ) : !data ? null : (
            <div className="grid gap-6 p-5 lg:grid-cols-[300px_minmax(0,1fr)]">
              {/* summary */}
              <aside className="space-y-4 lg:sticky lg:top-0 lg:self-start">
                {(data.lead || ident) && (() => {
                  const who = data.lead || ident!;
                  return (
                    <div className="rounded-xl bg-violet-50/60 p-3 ring-1 ring-violet-200">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-violet-700">{data.lead ? 'Lead' : 'Recognized visitor'}</div>
                      <div className="font-semibold text-slate-900">{who.name || 'No name'}</div>
                      {who.phone && <a href={`tel:${who.phone}`} className="block text-sm text-blue-700 hover:underline">{who.phone}</a>}
                      {who.email && <a href={`mailto:${who.email}`} className="block truncate text-sm text-blue-700 hover:underline">{who.email}</a>}
                      <LeadByTags identity={ident} className="mt-2" />
                      {!data.lead && ident && (
                        <div className="mt-1.5 text-[11px] leading-snug text-slate-500">
                          {ident.via === 'device' ? 'Same device and network as an inquiry on another dealer\'s site.' : 'Same contact details as an inquiry at another dealership.'} No inquiry on this site yet.
                        </div>
                      )}
                    </div>
                  );
                })()}
                <div className="grid grid-cols-2 gap-2">
                  {([
                    ['Visits', num(s.sessions), 'text-indigo-700'],
                    ['Vehicle views', num(s.vdpViews), 'text-cyan-700'],
                    ['Vehicles', num(s.vehiclesViewed), 'text-cyan-700'],
                    ['Time on site', s.totalTimeSec ? duration(s.totalTimeSec) : '—', 'text-slate-900'],
                    ['Deepest scroll', s.maxScrollDepth ? `${s.maxScrollDepth}%` : '—', 'text-slate-900'],
                    ['Intent score', `${s.intentScore} · ${s.score}`, s.intentScore === 'HOT' ? 'text-orange-600' : s.intentScore === 'WARM' ? 'text-amber-600' : 'text-slate-500'],
                  ] as [string, React.ReactNode, string][]).map(([l, val, tone]) => (
                    <div key={l} className="rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{l}</div>
                      <div className={cx('text-base font-bold', tone)}>{val}</div>
                    </div>
                  ))}
                </div>
                <div className="divide-y divide-slate-100 rounded-xl px-3 py-1 ring-1 ring-slate-200">
                  <Fact label="First seen">{dayTime(p.firstSeen || s.firstSeen)}</Fact>
                  <Fact label="Last seen">{dayTime(p.lastSeen || v.lastSeen)} <span className="text-slate-400">({ago(p.lastSeen || v.lastSeen)})</span></Fact>
                  <Fact label="Device">
                    <span className="inline-flex items-center gap-1"><Device className="h-3 w-3 text-slate-400" /> {[p.device || v.device, p.model].filter(Boolean).join(' · ') || '—'}</span>
                  </Fact>
                  <Fact label="Browser">{p.browser || '—'}</Fact>
                  <Fact label="Operating system">{p.os || '—'}</Fact>
                  <Fact label="Came from">{p.referrer ? <span className="break-all">{p.referrer}</span> : <span className="text-slate-400">Direct / unknown</span>}</Fact>
                  <Fact label="IP address"><span className="text-slate-400">Not stored (privacy)</span></Fact>
                  <Fact label="Events recorded">{num(p.events ?? events.length)}</Fact>
                </div>
                {p.userAgent && (
                  <details className="rounded-xl px-3 py-2 text-xs ring-1 ring-slate-200">
                    <summary className="cursor-pointer font-medium text-slate-500">Browser details (user agent)</summary>
                    <p className="mt-1 break-all font-mono text-[10px] leading-relaxed text-slate-500">{p.userAgent}</p>
                  </details>
                )}
                <div>
                  <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">Vehicles viewed</div>
                  {!v.vehicles?.length ? (
                    <p className="text-xs text-slate-400">No vehicle page viewed.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {v.vehicles.map((c: any) => (
                        <li key={c.id} className="flex items-center gap-2 rounded-lg bg-cyan-50/50 p-1.5 ring-1 ring-inset ring-cyan-100">
                          <VehicleThumb src={c.image} alt={c.title || 'Vehicle'} className="h-9 w-12" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-slate-800">{c.title || 'Vehicle'}</div>
                            <div className="text-[11px] text-slate-500">{c.price ? `${money(c.price)} · ` : ''}viewed {c.views}×</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </aside>

              {/* full event log */}
              <section className="min-w-0">
                <div className="sticky top-0 z-10 -mx-1 mb-3 space-y-2 bg-white/95 px-1 pb-2 pt-0.5 backdrop-blur">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="mr-auto text-sm font-bold text-slate-900">
                      Activity log <span className="font-normal text-slate-400">· {num(shownCount)} of {num(events.length)} events</span>
                    </h3>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find in log…" className="w-44 rounded-lg border border-slate-300 py-1 pl-7 pr-2 text-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                    </div>
                    <button type="button" onClick={() => setNewestFirst(!newestFirst)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                      <ArrowUpDown className="h-3.5 w-3.5" /> {newestFirst ? 'Newest first' : 'Oldest first'}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {LOG_TABS.map((t) => (
                      <button key={t.key} type="button" onClick={() => setTab(t.key)} className={cx('rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset transition', tab === t.key ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')}>
                        {t.label} <span className={tab === t.key ? 'text-slate-300' : 'text-slate-400'}>{num(counts[t.key] || 0)}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {p.truncated && <p className="mb-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">This visitor has a very long history — the newest {num(events.length)} events are shown.</p>}
                {!visits.length ? (
                  <p className="py-10 text-center text-sm text-slate-400">No events match.</p>
                ) : (
                  <div className="space-y-5">
                    {visits.map((vi) => {
                      const mins = Math.round((new Date(vi.last.at).getTime() - new Date(vi.first.at).getTime()) / 1000);
                      return (
                        <div key={vi.n}>
                          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-indigo-50/70 px-3 py-1.5 text-xs">
                            <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wide text-indigo-700"><Clock className="h-3.5 w-3.5" /> Visit {vi.n}</span>
                            <span className="font-medium text-slate-700">{dayTime(vi.first.at)}</span>
                            <span className="text-slate-400">· {mins > 0 ? duration(mins) : 'under a minute'} · {num(vi.total)} events</span>
                            {vi.entry && <span className="text-slate-400">· landed on <span className="font-mono text-slate-600">{vi.entry}</span></span>}
                            {vi.referrer && <span className="text-slate-400">· from <span className="text-slate-600">{vi.referrer}</span></span>}
                          </div>
                          <ol className="relative ml-3 border-l-2 border-slate-100">
                            {vi.list.map((e) => {
                              const m = EV[e.type] || EV_OTHER;
                              const Icon = m.icon;
                              const { label, rest } = describe(e);
                              return (
                                <li key={e.id} className="relative py-1.5 pl-6 pr-1 hover:bg-slate-50/70">
                                  <span className={cx('absolute -left-[11px] top-2 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-white', m.cls)}>
                                    <Icon className="h-3 w-3" />
                                  </span>
                                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                    <span className="w-[86px] shrink-0 font-mono text-[11px] tabular-nums text-slate-400" title={new Date(e.at).toLocaleString()}>{clock(e.at)}</span>
                                    <span className={cx('rounded px-1.5 py-px text-[10px] font-bold uppercase tracking-wide', m.cls)}>{m.badge}</span>
                                    <span className="min-w-0 text-sm text-slate-700">{label}</span>
                                  </div>
                                  <div className="ml-[94px] mt-0.5 flex flex-wrap gap-1 text-[11px] text-slate-500">
                                    {e.pagePath && <span className="max-w-full truncate rounded bg-slate-100 px-1.5 py-px font-mono" title={e.pagePath}>{e.pagePath}</span>}
                                    {rest && <span className="max-w-full break-all rounded bg-blue-50 px-1.5 py-px text-blue-800">{rest}</span>}
                                    {e.type !== 'SCROLL_DEPTH' && e.scrollDepth ? <span className="rounded bg-slate-100 px-1.5 py-px">{e.scrollDepth}% read</span> : null}
                                    {e.type !== 'TIME_SPENT' && e.durationSec ? <span className="rounded bg-slate-100 px-1.5 py-px">{duration(e.durationSec)}</span> : null}
                                    {e.vehicleId && e.type !== 'VIEW_VDP' && <span className="rounded bg-cyan-50 px-1.5 py-px text-cyan-800">{e.vehicleTitle || `Vehicle ${e.vehicleId.slice(0, 8)}`}</span>}
                                  </div>
                                </li>
                              );
                            })}
                          </ol>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function ActionChip({ icon: Icon, n, label, tone }: { icon: React.ElementType; n: number; label: string; tone: string }) {
  if (!n) return null;
  return (
    <span title={`${n} ${label}`} className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset', tone)}>
      <Icon className="h-3 w-3" /> {n}
    </span>
  );
}

function VisitorRow({ v, open, onOpen, showDealer, fresh }: { v: any; open: boolean; onOpen: () => void; showDealer: boolean; fresh: boolean }) {
  const name = identityName(v.lead, v.identity) || `Visitor #${shortVisitor(v.visitorId)}`;
  const known = !!(v.lead || v.identity);
  const Device = v.device === 'desktop' ? Monitor : Smartphone;
  const more = Math.max(0, v.vehiclesViewed - v.vehicles.slice(0, 2).length);
  return (
    <li className={cx('transition-colors duration-1000', fresh ? 'bg-emerald-50' : open ? 'bg-blue-50/60 shadow-[inset_4px_0_0_#2563eb]' : v.highIntent ? 'hover:bg-orange-50/40' : 'hover:bg-blue-50/30')}>
      <button type="button" onClick={onOpen} aria-haspopup="dialog" title="Open this visitor's full activity" className="grid w-full grid-cols-1 items-center gap-3 px-5 py-3.5 text-left md:grid-cols-[minmax(0,1.25fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_110px]">
        {/* who + where */}
        <div className="flex min-w-0 items-center gap-3">
          <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold', v.linked || known ? 'bg-gradient-to-br from-violet-500 to-indigo-500 text-white' : v.repeat ? 'bg-indigo-100 text-indigo-600' : 'bg-blue-50 text-blue-500')}>
            {known ? (name[0] || '?').toUpperCase() : <Users className="h-4 w-4" />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cx('truncate text-sm font-semibold', v.linked || known ? 'text-violet-900' : 'text-slate-900')}>{name}</span>
              {v.linked && <span className="rounded-full bg-violet-100 px-1.5 py-px text-[10px] font-bold uppercase text-violet-700 ring-1 ring-inset ring-violet-600/20">Lead</span>}
              <LeadByTags identity={v.identity} />
              {v.repeat ? (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-1.5 py-px text-[10px] font-bold uppercase text-indigo-700 ring-1 ring-inset ring-indigo-600/20" title={`${v.sessions} visits in total`}>
                  <Repeat className="h-2.5 w-2.5" /> {v.sessions} visits
                </span>
              ) : (
                <span className="rounded-full bg-blue-50 px-1.5 py-px text-[10px] font-bold uppercase text-blue-600 ring-1 ring-inset ring-blue-600/15">New</span>
              )}
              {v.highIntent && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-gradient-to-r from-amber-400 to-orange-500 px-1.5 py-px text-[10px] font-bold uppercase text-white shadow-sm">
                  <Flame className="h-3 w-3" /> High intent
                </span>
              )}
            </div>
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-slate-500">
              <AreaTag city={v.city} region={v.region} country={v.country} className="max-w-[230px]" />
              {showDealer && <span className="truncate">{v.dealerName}</span>}
              <Device className="h-3 w-3 shrink-0 text-slate-400" />
            </div>
          </div>
        </div>
        {/* vehicles */}
        <div className="min-w-0">
          {!v.vehicles.length ? (
            <span className="text-xs text-slate-400">Browsed pages · no vehicle viewed</span>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              {v.vehicles.slice(0, 2).map((c: any) => (
                <span key={c.id} className="flex min-w-0 items-center gap-1.5 rounded-lg bg-cyan-50/60 p-1 pr-2 ring-1 ring-inset ring-cyan-200" title={`${c.title || 'Vehicle'}${c.price ? ` · ${money(c.price)}` : ''} · viewed ${c.views}×`}>
                  <VehicleThumb src={c.image} alt={c.title || 'Vehicle'} className="h-7 w-9" />
                  <span className="max-w-[150px] truncate text-[11px] font-medium text-slate-700">{c.title || 'Vehicle'}</span>
                  {c.views > 1 && <span className="text-[10px] font-bold text-cyan-700">×{c.views}</span>}
                </span>
              ))}
              {more > 0 && <span className="shrink-0 text-[11px] font-semibold text-slate-500" title={`${more} more — open the visitor to see all`}>+{more} more</span>}
            </div>
          )}
        </div>
        {/* actions */}
        <div className="flex flex-wrap items-center gap-1">
          <ActionChip icon={Eye} n={v.vdpViews} label="vehicle page views" tone="bg-cyan-50 text-cyan-800 ring-cyan-600/20" />
          <ActionChip icon={Phone} n={v.calls} label="call clicks" tone="bg-emerald-100 text-emerald-800 ring-emerald-600/25" />
          <ActionChip icon={MessageCircle} n={v.whatsapp} label="WhatsApp clicks" tone="bg-emerald-100 text-emerald-800 ring-emerald-600/25" />
          <ActionChip icon={MapPin} n={v.directions} label="direction requests" tone="bg-sky-50 text-sky-700 ring-sky-600/20" />
          <ActionChip icon={Send} n={v.inquiries + v.forms} label="forms / inquiries" tone="bg-violet-100 text-violet-800 ring-violet-600/25" />
          {!v.vdpViews && !v.calls && !v.whatsapp && !v.directions && !v.inquiries && !v.forms && <span className="text-xs text-slate-400">{num(v.events)} page events</span>}
        </div>
        {/* when */}
        <div className="text-xs md:text-right">
          <div className="font-semibold text-slate-700" title={dateTime(v.lastSeen)}>{ago(v.lastSeen)}</div>
          <div className="text-slate-400" title={`First seen ${dateTime(v.firstSeen)}`}>since {new Date(v.firstSeen).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</div>
        </div>
      </button>
    </li>
  );
}

const PILL_ON = {
  slate: 'bg-slate-900 text-white ring-slate-900',
  indigo: 'bg-indigo-600 text-white ring-indigo-600',
  blue: 'bg-blue-600 text-white ring-blue-600',
  orange: 'bg-gradient-to-r from-amber-500 to-orange-500 text-white ring-orange-500',
};
function Pill({ on, onClick, children, tone = 'slate' }: { on: boolean; onClick: () => void; children: React.ReactNode; tone?: keyof typeof PILL_ON }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition', on ? PILL_ON[tone] : 'bg-white text-slate-600 ring-slate-300 hover:bg-slate-50 hover:text-slate-900')}
    >
      {children}
    </button>
  );
}

/** "All areas" — grouped by country, then state, then city */
function AreaSelect({ value, onChange, areas }: { value: string; onChange: (v: string) => void; areas: any }) {
  const countries: any[] = areas.countries;
  const unknown = countries.find((c) => !c.code);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Area" className={cx('w-52! py-1.5! text-xs!', value && 'border-teal-400 bg-teal-50 text-teal-900')}>
      <option value="">📍 All areas</option>
      {countries.filter((c) => c.code).map((c) => (
        <optgroup key={c.code} label={`${countryName(c.code)} (${num(c.visitors)})`}>
          <option value={areaValue(c.code)}>All of {countryName(c.code)} ({num(c.visitors)})</option>
          {c.regions.map((r: any) => (
            <FragmentOptions key={r.name} country={c.code} region={r} />
          ))}
        </optgroup>
      ))}
      {unknown && <option value="unknown">Unknown area ({num(unknown.visitors)})</option>}
      {value && !countries.length && <option value={value}>{areaValueLabel(value)}</option>}
    </Select>
  );
}
function FragmentOptions({ country, region }: { country: string; region: any }) {
  const showCities = region.cities.length > 1 || (region.cities[0] && region.cities[0].name);
  return (
    <>
      <option value={areaValue(country, region.name)}>{region.name || '(state not known)'} ({num(region.visitors)})</option>
      {showCities &&
        region.cities.map((x: any) => (
          <option key={x.name} value={areaValue(country, region.name, x.name)}>
            {'    '}↳ {x.name || '(city not known)'} ({num(x.visitors)})
          </option>
        ))}
    </>
  );
}

function VisitorList({ qs, filters, setFilters, areas, showDealer, label, live, setLive }: { qs: string; filters: ListFilters; setFilters: (f: ListFilters) => void; areas: any; showDealer: boolean; label: string; live: boolean; setLive: (on: boolean) => void }) {
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  // the visitor whose activity modal is open (kept even if a live refresh / filter drops them from the list)
  const [open, setOpen] = useState<any | null>(null);
  const closeModal = useCallback(() => setOpen(null), []);
  useEffect(() => {
    const id = setTimeout(() => setQ(term.trim()), 300);
    return () => clearTimeout(id);
  }, [term]);
  useEffect(() => {
    setPage(1);
  }, [qs, filters, q]);
  const pageSize = 20;
  const path = `/platform/visitors/people?${qs}&segment=${filters.segment}&intent=${filters.highIntent ? 'high' : ''}&event=${filters.event}&lead=${filters.lead}&area=${encodeURIComponent(filters.area)}&q=${encodeURIComponent(q)}&page=${page}&pageSize=${pageSize}`;
  const { data, loading, error, reload, setData } = useApi(path);
  // live: page 1 only (on later pages new visitors would shift the rows while reading)
  const [updated, setUpdated] = useState(() => Date.now());
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const seen = useRef<{ path: string; keys: Set<string> } | null>(null);
  useEffect(() => {
    if (!data) return;
    const keys = new Set<string>((data.items || []).map((v: any) => `${v.tenantId}|${v.visitorId}`));
    const prev = seen.current;
    // only a refresh of the SAME list marks new rows (not a new page / filter)
    if (prev && prev.path === path) {
      const added = [...keys].filter((k) => !prev.keys.has(k));
      if (added.length) {
        setFresh(new Set(added));
        const t = setTimeout(() => setFresh(new Set()), 4000);
        seen.current = { path, keys };
        return () => clearTimeout(t);
      }
    }
    seen.current = { path, keys };
  }, [data, path]);
  useEffect(() => setUpdated(Date.now()), [data]);
  useLiveRefresh(path, setData, LIST_MS, live && page === 1 && !!data);
  const c = data?.counts;
  const set = (p: Partial<ListFilters>) => setFilters({ ...filters, ...p });
  const any = !sameFilters(filters, NO_LIST_FILTERS) || !!q;
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const sel = 'py-1.5! text-xs!';

  return (
    <Card
      pad={false}
      title={
        <span className="inline-flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-100 text-blue-700"><Users className="h-3.5 w-3.5" /></span> Visitors <span className="font-medium text-slate-400">· {label}</span>
          {loading && data && <Spinner className="h-3.5 w-3.5" />}
        </span>
      }
      actions={
        <>
          <LivePill on={live} onToggle={() => setLive(!live)} updated={updated} note={live && page > 1 ? 'page 1 only' : undefined} />
          <button type="button" onClick={() => void reload()} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </>
      }
    >
      <div className="space-y-2.5 border-b border-slate-100 bg-slate-50/50 px-5 py-3">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
          <div className="relative lg:w-80">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Search vehicle, VIN, stock #, name, phone, city…"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-8 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
            />
            {term && (
              <button type="button" onClick={() => setTerm('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Pill on={filters.segment === 'all'} onClick={() => set({ segment: 'all' })}>All {c && <span className="opacity-70">{num(c.all)}</span>}</Pill>
            <Pill tone="indigo" on={filters.segment === 'repeat'} onClick={() => set({ segment: 'repeat' })}><Repeat className="h-3 w-3" /> Repeat {c && <span className="opacity-70">{num(c.repeat)}</span>}</Pill>
            <Pill tone="blue" on={filters.segment === 'new'} onClick={() => set({ segment: 'new' })}>New {c && <span className="opacity-70">{num(c.new)}</span>}</Pill>
            <span className="mx-1 hidden h-5 w-px bg-slate-200 sm:block" />
            <Pill tone="orange" on={filters.highIntent} onClick={() => set({ highIntent: !filters.highIntent })}>
              <Flame className="h-3 w-3" /> High intent {c && <span className="opacity-80">{num(c.highIntent)}</span>}
            </Pill>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={filters.event} onChange={(e) => set({ event: e.target.value })} aria-label="Event type" className={cx('w-52!', sel, filters.event && 'border-emerald-400 bg-emerald-50 text-emerald-900')}>
            {EVENT_FILTERS.map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </Select>
          <Select value={filters.lead} onChange={(e) => set({ lead: e.target.value })} aria-label="Lead status" className={cx('w-52!', sel, filters.lead && 'border-violet-400 bg-violet-50 text-violet-900')}>
            {LEAD_FILTERS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
                {c && v === 'linked' ? ` (${num(c.linked)})` : c && v === 'anonymous' ? ` (${num(c.anonymous)})` : ''}
              </option>
            ))}
          </Select>
          <AreaSelect value={filters.area} onChange={(area) => set({ area })} areas={areas} />
          {any && (
            <button type="button" onClick={() => { setTerm(''); setFilters(NO_LIST_FILTERS); }} className="ml-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-white hover:text-slate-900">
              <X className="h-3.5 w-3.5" /> Clear all
            </button>
          )}
        </div>
      </div>
      <div className="hidden grid-cols-[minmax(0,1.25fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_110px_20px] gap-3 border-b border-slate-100 bg-slate-50 px-5 py-2 text-[10.5px] font-bold uppercase tracking-wide text-slate-500 md:grid">
        <span>Visitor · area</span>
        <span>Vehicles viewed</span>
        <span>Actions</span>
        <span className="text-right">Last seen</span>
        <span />
      </div>
      {loading && !data ? (
        <Loading text="Loading visitors…" />
      ) : error ? (
        <div className="p-4"><ErrorBox error={error} retry={reload} /></div>
      ) : !data?.items.length ? (
        any ? (
          <Empty title="No visitor matches" desc="Try another search, or clear the filters." />
        ) : (
          <Empty title="No visitors in this period" desc="Visitors appear here as soon as people browse the dealer websites." />
        )
      ) : (
        <>
          <ul className="divide-y divide-slate-100">
            {data.items.map((v: any) => {
              const key = `${v.tenantId}|${v.visitorId}`;
              return <VisitorRow key={key} v={v} showDealer={showDealer} fresh={fresh.has(key)} open={!!open && `${open.tenantId}|${open.visitorId}` === key} onOpen={() => setOpen(v)} />;
            })}
          </ul>
          <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            <span>
              {num((page - 1) * pageSize + 1)}–{num(Math.min(data.total, page * pageSize))} of <b className="text-slate-700">{num(data.total)}</b> visitors
            </span>
            {pages > 1 && (
              <div className="flex items-center gap-1">
                <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                  Previous
                </button>
                <span className="px-2 font-semibold">{page} / {pages}</span>
                <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                  Next
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {open && <VisitorModal v={open} live={live} showDealer={showDealer} onClose={closeModal} />}
    </Card>
  );
}

/* ───────────────────────── Page ───────────────────────── */

export default function VisitorIntelligence() {
  const [period, setPeriod] = useState<Period>(DEFAULT_PERIOD);
  const [tenantId, setTenantId] = useState('');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const f = readUrlFilters();
    setPeriod(f.period);
    setTenantId(f.tenantId);
    setReady(true);
  }, []);
  useEffect(() => {
    if (ready) writeUrlFilters(period, tenantId);
  }, [ready, period, tenantId]);

  const qs = `${periodQuery(period)}&tenantId=${encodeURIComponent(tenantId)}`;
  const overviewPath = ready ? `/platform/visitors/overview?${qs}` : null;
  const { data, loading, error, reload, setData } = useApi(overviewPath);
  // live updates (Visitors list, open journey, cards): on by default, remembered in this browser
  const [live, setLiveState] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem('pa_visitors_live') === 'off') setLiveState(false);
    } catch {
      /* storage blocked: stays on */
    }
  }, []);
  const setLive = (on: boolean) => {
    setLiveState(on);
    try {
      localStorage.setItem('pa_visitors_live', on ? 'on' : 'off');
    } catch {
      /* not remembered */
    }
  };
  useLiveRefresh(overviewPath, setData, OVERVIEW_MS, live && !!data);
  const k = data?.kpis;
  const label = periodLabel(data?.range);
  const dates = periodDates(data?.range);

  const [filters, setFilters] = useState<ListFilters>(NO_LIST_FILTERS);
  const [activeKpi, setActiveKpi] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const reveal = () => requestAnimationFrame(() => listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  const showList = useCallback((patch: Partial<ListFilters>, kpi: string | null = null) => {
    setFilters({ ...NO_LIST_FILTERS, ...patch });
    setActiveKpi(kpi);
    reveal();
  }, []);
  /** a KPI card: set its filter (click again = back to all visitors) */
  const card = (id: string, patch: Partial<ListFilters>) => () => (activeKpi === id ? showList({}, null) : showList(patch, id));
  // a filter changed by hand: no KPI card is "the" filter any more
  const setListFilters = (f: ListFilters) => {
    setFilters(f);
    setActiveKpi(null);
  };

  return (
    <div className="pt-1">
      <PageHeader
        title="Visitor Intelligence"
        desc={
          <>
            Who visits the dealer websites, what they look at and who is ready to buy.
            {data && <span className="ml-1 text-slate-400">Days run 12:00 AM – 12:00 AM ({data.range.timeZone.replace(/_/g, ' ')}).</span>}
          </>
        }
        actions={
          <>
            <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="w-52!" aria-label="Dealership">
              <option value="">All dealerships</option>
              {data?.dealerships.map((d: any) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
            <PeriodPicker value={period} onChange={setPeriod} />
          </>
        }
      />
      {(loading && !data) || !ready ? (
        <Loading />
      ) : error ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data ? null : (
        <div className={cx('space-y-6 transition-opacity', loading && 'opacity-60')}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-7">
            <Kpi
              accent="blue"
              label={<>Visitors (Today • 12AM–12AM)</>}
              value={num(k.today.visitors)}
              sub={`${num(k.today.events)} events today`}
              icon={<Users className="h-4 w-4" />}
              active={activeKpi === 'today'}
              hint="Show today's visitors"
              onClick={() => {
                if (activeKpi === 'today') return showList({}, null);
                setPeriod({ range: 'today', from: '', to: '' });
                showList({}, 'today');
              }}
            />
            <Kpi
              accent="sky"
              label={data.range.key === 'today' ? 'High-intent visitors' : `Visitors · ${label}`}
              value={num(data.range.key === 'today' ? k.highIntent : k.visitors)}
              sub={data.range.key === 'today' ? 'called, messaged, inquired or viewed 3+ cars' : <>{num(k.events)} events · {dates}</>}
              icon={data.range.key === 'today' ? <Flame className="h-4 w-4" /> : <Users className="h-4 w-4" />}
              active={activeKpi === 'period'}
              hint={data.range.key === 'today' ? 'Show high-intent visitors' : 'Show all visitors'}
              onClick={card('period', data.range.key === 'today' ? { highIntent: true } : {})}
            />
            <Kpi
              accent="indigo"
              label="Repeat visitors"
              value={num(k.repeatVisitors)}
              sub={<>{k.repeatPct}% of visitors · {num(k.newVisitors)} new</>}
              icon={<Repeat className="h-4 w-4" />}
              active={activeKpi === 'repeat'}
              hint="Show repeat visitors"
              onClick={card('repeat', { segment: 'repeat' })}
            />
            <Kpi
              accent="cyan"
              label="Vehicle page views"
              value={num(k.vdpViews)}
              sub={label}
              icon={<Eye className="h-4 w-4" />}
              active={activeKpi === 'vdp'}
              hint="Show visitors who viewed cars"
              onClick={card('vdp', { event: 'vdp' })}
            />
            <Kpi
              accent="emerald"
              label="Call / WhatsApp clicks"
              value={num(k.callClicks + k.whatsappClicks)}
              sub={
                <>
                  <Phone className="-mt-0.5 inline h-3 w-3 text-emerald-600" /> {num(k.callClicks)} calls · <MessageCircle className="-mt-0.5 inline h-3 w-3 text-emerald-600" /> {num(k.whatsappClicks)} WhatsApp
                </>
              }
              icon={<Phone className="h-4 w-4" />}
              active={activeKpi === 'contact'}
              hint="Show who called / messaged"
              onClick={card('contact', { event: 'contact' })}
            />
            <Kpi
              accent="amber"
              label="Identified leads"
              value={num(k.identifiedLeads)}
              sub={`${num(k.leads)} inquiries · ${num(k.linkedVisitors)} visitors linked`}
              icon={<UserCheck className="h-4 w-4" />}
              active={activeKpi === 'leads'}
              hint="Show visitors linked to a lead"
              onClick={card('leads', { lead: 'linked' })}
            />
            <Kpi
              accent="rose"
              label="Conversion rate"
              value={`${k.conversionRate}%`}
              sub={`identified leads ÷ ${num(k.visitors)} visitors`}
              icon={<Target className="h-4 w-4" />}
              active={activeKpi === 'conversion'}
              hint="Show visitors linked to a lead"
              onClick={card('conversion', { lead: 'linked' })}
            />
          </div>

          <DealerBreakdown dealers={data.dealers} label={label} />

          <div className="grid gap-6 lg:grid-cols-3">
            <TopVehiclesCard items={data.topVehicles} href={filtersHref('/platform/visitors/top-vehicles', period, tenantId)} />
            <RepeatCard k={k} repeat={data.repeat} onShow={(segment) => showList({ segment }, segment === 'repeat' ? 'repeat' : null)} />
            <AreasCard areas={data.areas} active={filters.area} onPick={(area) => showList({ area })} />
          </div>

          <div ref={listRef} className="scroll-mt-20">
            <VisitorList qs={qs} filters={filters} setFilters={setListFilters} areas={data.areas} showDealer={!tenantId} label={label} live={live} setLive={setLive} />
          </div>
        </div>
      )}
    </div>
  );
}
