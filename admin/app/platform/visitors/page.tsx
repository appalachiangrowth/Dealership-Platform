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
 *      filters; click a visitor to see their whole journey.
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, Car, ChevronDown, Clock, Eye, FileText, Flame, MapPin, MessageCircle, Monitor, Phone, RefreshCw, Repeat, Search,
  Send, Smartphone, Target, UserCheck, Users, X,
} from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { Card, Empty, ErrorBox, Loading, PageHeader, Select, Spinner, cx } from '@/components/ui';
import { AreaTag, CountryTag, Kpi, PeriodPicker, VehicleThumb } from '@/components/VisitorBits';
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

const STEP_ICON: Record<string, { icon: React.ElementType; cls: string }> = {
  PAGE_VIEW: { icon: Eye, cls: 'bg-slate-100 text-slate-500' },
  VIEW_VDP: { icon: Car, cls: 'bg-cyan-50 text-cyan-700' },
  CALL_CLICK: { icon: Phone, cls: 'bg-emerald-100 text-emerald-700' },
  WHATSAPP_CLICK: { icon: MessageCircle, cls: 'bg-emerald-100 text-emerald-700' },
  GET_DIRECTIONS: { icon: MapPin, cls: 'bg-sky-100 text-sky-700' },
  FORM_START: { icon: FileText, cls: 'bg-amber-100 text-amber-700' },
  LEAD_SUBMITTED: { icon: Send, cls: 'bg-violet-100 text-violet-700' },
};

function Journey({ v }: { v: any }) {
  const { data, loading, error, reload } = useApi(`/platform/visitors/journey?tenantId=${encodeURIComponent(v.tenantId)}&visitorId=${encodeURIComponent(v.visitorId)}`);
  if (loading && !data) return <div className="flex items-center gap-2 px-5 py-6 text-sm text-slate-500"><Spinner className="h-4 w-4" /> Loading journey…</div>;
  if (error) return <div className="p-4"><ErrorBox error={error} retry={reload} /></div>;
  if (!data) return null;
  const s = data.summary;
  const tiles: [string, React.ReactNode, string][] = [
    ['Visits', num(s.sessions), 'text-indigo-700'],
    ['Vehicle views', num(s.vdpViews), 'text-cyan-700'],
    ['Vehicles', num(s.vehiclesViewed), 'text-cyan-700'],
    ['Time on site', s.totalTimeSec ? duration(s.totalTimeSec) : '—', 'text-slate-900'],
    ['Deepest scroll', s.maxScrollDepth ? `${s.maxScrollDepth}%` : '—', 'text-slate-900'],
    ['Intent', `${s.intentScore} · ${s.score}`, s.intentScore === 'HOT' ? 'text-orange-600' : s.intentScore === 'WARM' ? 'text-amber-600' : 'text-slate-500'],
  ];
  const visits: any[][] = [];
  for (const t of data.timeline) {
    if (t.newVisit || !visits.length) visits.push([]);
    visits[visits.length - 1].push(t);
  }
  visits.reverse();
  return (
    <div className="grid gap-5 border-t border-blue-100 bg-gradient-to-b from-blue-50/40 to-white px-5 py-4 lg:grid-cols-[270px_minmax(0,1fr)]">
      <div className="space-y-3">
        {data.lead && (
          <div className="rounded-xl bg-white p-3 ring-1 ring-violet-200">
            <div className="text-[11px] font-bold uppercase tracking-wide text-violet-700">Lead</div>
            <div className="font-semibold text-slate-900">{data.lead.name || 'No name'}</div>
            {data.lead.phone && <a href={`tel:${data.lead.phone}`} className="block text-sm text-blue-700 hover:underline">{data.lead.phone}</a>}
            {data.lead.email && <a href={`mailto:${data.lead.email}`} className="block truncate text-sm text-blue-700 hover:underline">{data.lead.email}</a>}
          </div>
        )}
        <AreaTag city={s.city} region={s.region} country={data.country} />
        <div className="grid grid-cols-3 gap-2">
          {tiles.map(([l, val, tone]) => (
            <div key={l} className="rounded-lg bg-white px-2 py-1.5 ring-1 ring-slate-200">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{l}</div>
              <div className={cx('text-sm font-bold', tone)}>{val}</div>
            </div>
          ))}
        </div>
        <div className="text-[11px] leading-relaxed text-slate-500">
          First seen {dateTime(s.firstSeen)}
          <br />
          Visitor ID <span className="select-all font-mono">{v.visitorId}</span>
        </div>
      </div>
      <div className="max-h-[420px] space-y-4 overflow-y-auto pr-1">
        {visits.map((list, i) => (
          <div key={i}>
            <div className="mb-1.5 flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-indigo-700">
              <Clock className="h-3.5 w-3.5" /> Visit {visits.length - i} · {dateTime(list[0].at)}
            </div>
            <ol className="relative ml-3 space-y-1.5 border-l-2 border-indigo-100 pl-4">
              {list.map((t: any, j: number) => {
                const ic = STEP_ICON[t.type] || STEP_ICON.PAGE_VIEW;
                const Icon = ic.icon;
                return (
                  <li key={j} className="relative text-sm">
                    <span className={cx('absolute -left-[28px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-white', ic.cls)}>
                      <Icon className="h-3 w-3" />
                    </span>
                    <span className="text-slate-800">{t.label}</span>
                    <span className="ml-2 text-[11px] text-slate-400">
                      {new Date(t.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                      {t.scrollDepth ? ` · ${t.scrollDepth}% read` : ''}
                      {t.durationSec ? ` · ${duration(t.durationSec)}` : ''}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
    </div>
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

function VisitorRow({ v, open, onToggle, showDealer }: { v: any; open: boolean; onToggle: () => void; showDealer: boolean }) {
  const name = v.lead ? v.lead.name || v.lead.phone || v.lead.email || 'Lead' : `Visitor #${shortVisitor(v.visitorId)}`;
  const Device = v.device === 'desktop' ? Monitor : Smartphone;
  const more = Math.max(0, v.vehiclesViewed - v.vehicles.slice(0, 2).length);
  return (
    <li className={cx('transition', open ? 'bg-white shadow-[inset_4px_0_0_#2563eb]' : v.highIntent ? 'hover:bg-orange-50/40' : 'hover:bg-blue-50/30')}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="grid w-full grid-cols-1 items-center gap-3 px-5 py-3.5 text-left md:grid-cols-[minmax(0,1.25fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_110px_20px]">
        {/* who + where */}
        <div className="flex min-w-0 items-center gap-3">
          <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold', v.linked ? 'bg-gradient-to-br from-violet-500 to-indigo-500 text-white' : v.repeat ? 'bg-indigo-100 text-indigo-600' : 'bg-blue-50 text-blue-500')}>
            {v.lead ? (name[0] || '?').toUpperCase() : <Users className="h-4 w-4" />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cx('truncate text-sm font-semibold', v.linked ? 'text-violet-900' : 'text-slate-900')}>{name}</span>
              {v.linked && <span className="rounded-full bg-violet-100 px-1.5 py-px text-[10px] font-bold uppercase text-violet-700 ring-1 ring-inset ring-violet-600/20">Lead</span>}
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
        <ChevronDown className={cx('hidden h-4 w-4 text-slate-400 transition md:block', open && 'rotate-180 text-blue-600')} />
      </button>
      {open && <Journey v={v} />}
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

function VisitorList({ qs, filters, setFilters, areas, showDealer, label }: { qs: string; filters: ListFilters; setFilters: (f: ListFilters) => void; areas: any; showDealer: boolean; label: string }) {
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setQ(term.trim()), 300);
    return () => clearTimeout(id);
  }, [term]);
  useEffect(() => {
    setPage(1);
    setOpen(null);
  }, [qs, filters, q]);
  const pageSize = 20;
  const { data, loading, error, reload } = useApi(
    `/platform/visitors/people?${qs}&segment=${filters.segment}&intent=${filters.highIntent ? 'high' : ''}&event=${filters.event}&lead=${filters.lead}&area=${encodeURIComponent(filters.area)}&q=${encodeURIComponent(q)}&page=${page}&pageSize=${pageSize}`,
  );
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
        <button type="button" onClick={() => void reload()} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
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
              return <VisitorRow key={key} v={v} showDealer={showDealer} open={open === key} onToggle={() => setOpen(open === key ? null : key)} />;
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
  const { data, loading, error, reload } = useApi(ready ? `/platform/visitors/overview?${qs}` : null);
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
            <VisitorList qs={qs} filters={filters} setFilters={setListFilters} areas={data.areas} showDealer={!tenantId} label={label} />
          </div>
        </div>
      )}
    </div>
  );
}
