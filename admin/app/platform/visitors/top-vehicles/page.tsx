'use client';

/**
 * Platform Admin › Visitor Intelligence › Top viewed vehicles (opened from the dashboard's "View more", not in the
 * sidebar). Which vehicles buyers want most, overall or per dealership: views, unique visitors, visitors who came back
 * to the car, call / WhatsApp clicks, leads, a demand score and WHERE the interest comes from (Area → every city / state /
 * country the car was viewed from). Backend GET /platform/visitors/top-vehicles and /vehicle-areas.
 */
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Car, ChevronDown, Eye, Flame, MapPin, MessageCircle, Phone, Repeat, Search, Send, Users, X } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { Card, Empty, ErrorBox, Loading, Select, Spinner, cx } from '@/components/ui';
import { AreaTag, CountryTag, Kpi, PeriodPicker, VehicleThumb } from '@/components/VisitorBits';
import { ago, money, num } from '@/lib/format';
import { DEFAULT_PERIOD, areaLabel, filtersHref, periodDates, periodLabel, periodQuery, readUrlFilters, writeUrlFilters, type Period } from '@/lib/visitors';

type SortKey = 'demand' | 'views' | 'visitors' | 'repeatViewers' | 'contacts' | 'leads' | 'price';
/** fixed column widths (table-layout: fixed) so every column, DEMAND included, always fits the card */
const COLS: { key: SortKey; label: string; title?: string; width: string }[] = [
  { key: 'price', label: 'Price', width: 'w-[92px]' },
  { key: 'views', label: 'Views', title: 'Vehicle page views', width: 'w-[66px]' },
  { key: 'visitors', label: 'Unique', title: 'Unique visitors who viewed it', width: 'w-[70px]' },
  { key: 'repeatViewers', label: 'Repeat', title: 'Visitors who came back to this vehicle (views 30+ minutes apart)', width: 'w-[70px]' },
  { key: 'contacts', label: 'Call/WA', title: 'Call and WhatsApp clicks while on this vehicle', width: 'w-[82px]' },
  { key: 'leads', label: 'Leads', title: 'Inquiries about this vehicle', width: 'w-[62px]' },
];

const demandBar = (d: number) => (d >= 70 ? 'from-orange-400 to-red-500' : d >= 40 ? 'from-amber-300 to-orange-500' : d >= 15 ? 'from-yellow-200 to-amber-400' : 'from-slate-200 to-slate-300');

/** popup: every city / state / country this vehicle was viewed from */
function AreaDialog({ v, query, onClose }: { v: any; query: string; onClose: () => void }) {
  const { data, loading, error, reload } = useApi(`/platform/visitors/vehicle-areas?${query}&tenantId=${encodeURIComponent(v.tenantId)}&vehicleId=${encodeURIComponent(v.vehicleId)}`);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  const items: any[] = data?.items || [];
  const max = Math.max(1, ...items.map((x) => x.visitors));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={`Areas for ${v.title}`}>
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start gap-3 border-b border-slate-100 bg-gradient-to-r from-teal-50 to-cyan-50 px-5 py-4">
          <VehicleThumb src={v.image} alt={v.title} className="h-12 w-16" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-teal-700"><MapPin className="h-3.5 w-3.5" /> Where buyers are</div>
            <div className="truncate text-base font-bold text-slate-900">{v.title} {v.trim}</div>
            <div className="truncate text-xs text-slate-500">{v.dealerName}{v.stockNumber && <> · Stock #{v.stockNumber}</>} · {periodLabel(data?.range)}</div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-500 hover:bg-white" aria-label="Close"><X className="h-5 w-5" /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading && !data ? (
            <Loading text="Loading areas…" />
          ) : error ? (
            <div className="p-4"><ErrorBox error={error} retry={reload} /></div>
          ) : !items.length ? (
            <Empty title="No views in this period" />
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-[10.5px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left font-bold">Area (city, state, country)</th>
                  <th className="px-2 py-2 text-right font-bold">Views</th>
                  <th className="px-2 py-2 text-right font-bold">Unique</th>
                  <th className="px-2 py-2 text-right font-bold">Call/WA</th>
                  <th className="px-2 py-2 pr-4 text-right font-bold">Leads</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((a, i) => (
                  <tr key={i} className="hover:bg-teal-50/40">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <CountryTag code={a.country} full={false} />
                        <span className={cx('truncate', a.country ? 'font-medium text-slate-800' : 'text-slate-500')}>{a.country || a.city || a.region ? areaLabel(a) : 'Unknown area'}</span>
                        <span className="ml-auto shrink-0 text-[11px] text-slate-400">{a.pct}%</span>
                      </div>
                      <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-100">
                        <div className={cx('h-full rounded-full', a.country ? 'bg-gradient-to-r from-teal-400 to-cyan-500' : 'bg-slate-300')} style={{ width: `${(a.visitors / max) * 100}%` }} />
                      </div>
                    </td>
                    <td className="px-2 py-2.5 text-right font-semibold tabular-nums text-cyan-800">{num(a.views)}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-slate-700">{num(a.visitors)}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">
                      {a.calls + a.whatsapp > 0 ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">{num(a.calls + a.whatsapp)}</span> : <span className="text-slate-400">0</span>}
                    </td>
                    <td className="px-2 py-2.5 pr-4 text-right tabular-nums">
                      {a.leads > 0 ? <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">{num(a.leads)}</span> : <span className="text-slate-400">0</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <footer className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-500">Area of each view, from the visitor&apos;s location at the time. Click outside or press Esc to close.</footer>
      </div>
    </div>
  );
}

type CardKey = 'vehicles' | 'views' | 'visitors' | 'contacts' | 'leads';
const CARD_SORT: Record<CardKey, { key: SortKey; only?: 'contacts' | 'leads' }> = {
  vehicles: { key: 'demand' },
  views: { key: 'views' },
  visitors: { key: 'visitors' },
  contacts: { key: 'contacts', only: 'contacts' },
  leads: { key: 'leads', only: 'leads' },
};

export default function TopVehicles() {
  const [period, setPeriod] = useState<Period>(DEFAULT_PERIOD);
  const [tenantId, setTenantId] = useState('');
  const [ready, setReady] = useState(false);
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'demand', dir: -1 });
  const [only, setOnly] = useState<'contacts' | 'leads' | null>(null);
  const [activeCard, setActiveCard] = useState<CardKey | null>(null);
  const [areaOf, setAreaOf] = useState<any>(null);
  useEffect(() => {
    const f = readUrlFilters();
    setPeriod(f.period);
    setTenantId(f.tenantId);
    setReady(true);
  }, []);
  useEffect(() => {
    if (ready) writeUrlFilters(period, tenantId);
  }, [ready, period, tenantId]);

  const pq = periodQuery(period);
  const { data, loading, error, reload } = useApi(ready ? `/platform/visitors/top-vehicles?${pq}&tenantId=${encodeURIComponent(tenantId)}&limit=500` : null);

  const rows = useMemo(() => {
    const t = term.trim().toLowerCase();
    const list = (data?.items || [])
      .map((x: any, i: number) => ({ ...x, rank: i + 1, contacts: x.calls + x.whatsapp }))
      .filter((x: any) => !t || [x.title, x.trim, x.stockNumber, x.vin, x.dealerName, areaLabel(x.topArea)].some((s: string) => (s || '').toLowerCase().includes(t)))
      .filter((x: any) => !only || x[only] > 0);
    const val = (x: any) => (sort.key === 'demand' ? x.points : x[sort.key] ?? -1);
    return [...list].sort((a, b) => (val(a) - val(b)) * sort.dir || a.rank - b.rank);
  }, [data, term, sort, only]);

  const tot = data?.totals;
  const label = periodLabel(data?.range);
  const back = filtersHref('/platform/visitors', period, tenantId);
  const by = (key: SortKey) => {
    setActiveCard(null);
    setOnly(null);
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: -1 }));
  };
  const pickCard = (c: CardKey) => {
    if (activeCard === c) {
      setActiveCard(null);
      setOnly(null);
      setSort({ key: 'demand', dir: -1 });
      return;
    }
    setActiveCard(c);
    setOnly(CARD_SORT[c].only || null);
    setSort({ key: CARD_SORT[c].key, dir: -1 });
    requestAnimationFrame(() => document.getElementById('vehicle-demand')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  return (
    <div className="pt-1">
      <Link href={back} className="mb-3 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-semibold text-blue-700 hover:bg-blue-50">
        <ArrowLeft className="h-4 w-4" /> Back to Visitor Intelligence
      </Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-extrabold tracking-tight text-slate-900">Top viewed vehicles</h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Which cars buyers want most — and where those buyers are.
            {data && <span className="text-slate-400"> {periodDates(data.range)} · 12:00 AM – 12:00 AM.</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="w-52!" aria-label="Dealership">
            <option value="">All dealerships</option>
            {data?.dealerships.map((d: any) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
          <PeriodPicker value={period} onChange={setPeriod} options={['today', '7', '30', 'custom']} />
        </div>
      </div>

      {(loading && !data) || !ready ? (
        <Loading />
      ) : error ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data ? null : (
        <div className={cx('space-y-5 transition-opacity', loading && 'opacity-60')}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <Kpi accent="blue" label="Vehicles viewed" value={num(tot.vehicles)} sub="sorted by demand" icon={<Car className="h-4 w-4" />} active={activeCard === 'vehicles'} hint="Rank by demand" onClick={() => pickCard('vehicles')} />
            <Kpi accent="cyan" label="Total views" value={num(tot.views)} sub="vehicle page views" icon={<Eye className="h-4 w-4" />} active={activeCard === 'views'} hint="Sort by views" onClick={() => pickCard('views')} />
            <Kpi accent="indigo" label="Shoppers (unique)" value={num(tot.visitors)} sub="people who viewed a car" icon={<Users className="h-4 w-4" />} active={activeCard === 'visitors'} hint="Sort by unique visitors" onClick={() => pickCard('visitors')} />
            <Kpi accent="emerald" label="Call / WhatsApp" value={num(tot.contacts)} sub="clicks on a vehicle page" icon={<Phone className="h-4 w-4" />} active={activeCard === 'contacts'} hint="Only cars with calls / WhatsApp" onClick={() => pickCard('contacts')} />
            <Kpi accent="amber" label="Leads" value={num(tot.leads)} sub="inquiries about a car" icon={<Send className="h-4 w-4" />} active={activeCard === 'leads'} hint="Only cars with leads" onClick={() => pickCard('leads')} />
          </div>

          <div id="vehicle-demand" className="scroll-mt-20">
            <Card
              pad={false}
              title={
                <span className="inline-flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-md bg-orange-100 text-orange-600"><Flame className="h-3.5 w-3.5" /></span> Vehicle demand <span className="font-medium text-slate-400">· {label}</span>
                  {only && (
                    <button type="button" onClick={() => { setOnly(null); setActiveCard(null); }} className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold', only === 'leads' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800')}>
                      Only cars with {only === 'leads' ? 'leads' : 'calls / WhatsApp'} <X className="h-3 w-3" />
                    </button>
                  )}
                  {loading && <Spinner className="h-3.5 w-3.5" />}
                </span>
              }
              actions={
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    placeholder="Search car, stock #, VIN, area…"
                    className="w-72 rounded-lg border border-slate-300 py-1.5 pl-8 pr-7 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  />
                  {term && (
                    <button type="button" onClick={() => setTerm('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700">
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              }
            >
              {!rows.length ? (
                term || only ? <Empty title="No vehicle matches" desc="Try another search, or clear the filter." /> : <Empty title="No vehicle page views in this period" desc="Pick a longer period or another dealership." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1000px] table-fixed text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[10.5px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="w-[40px] px-2 py-2.5 text-center font-bold">#</th>
                        <th className="px-3 py-2.5 text-left font-bold">Vehicle</th>
                        {COLS.map((c) => (
                          <th key={c.key} className={cx('px-2 py-2.5 text-right font-bold', c.width)} title={c.title}>
                            <button type="button" onClick={() => by(c.key)} className={cx('inline-flex items-center gap-0.5 uppercase hover:text-slate-900', sort.key === c.key && 'text-blue-700')}>
                              {c.label}
                              <ChevronDown className={cx('h-3 w-3 transition', sort.key === c.key ? 'opacity-100' : 'opacity-0', sort.key === c.key && sort.dir === 1 && 'rotate-180')} />
                            </button>
                          </th>
                        ))}
                        <th className="w-[178px] px-2 py-2.5 text-left font-bold" title="Where this car's viewers are — click for every area">Area</th>
                        <th className="w-[118px] px-2 py-2.5 pr-4 text-left font-bold" title="Demand score 0–100 (views 1 · unique visitors 3 · repeat 6 · directions 5 · call / WhatsApp 10 · lead 20, relative to the top vehicle)">
                          <button type="button" onClick={() => by('demand')} className={cx('inline-flex items-center gap-0.5 uppercase hover:text-slate-900', sort.key === 'demand' && 'text-blue-700')}>
                            Demand
                            <ChevronDown className={cx('h-3 w-3 transition', sort.key === 'demand' ? 'opacity-100' : 'opacity-0', sort.key === 'demand' && sort.dir === 1 && 'rotate-180')} />
                          </button>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.map((v: any) => (
                        <tr key={v.tenantId + v.vehicleId} className="hover:bg-blue-50/30">
                          <td className="px-2 py-3 text-center">
                            <span className={cx('inline-flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold', v.rank === 1 ? 'bg-amber-400 text-white' : v.rank <= 3 ? 'bg-amber-100 text-amber-800' : 'text-slate-400')}>{v.rank}</span>
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex min-w-0 items-center gap-3">
                              <VehicleThumb src={v.image} alt={v.title} className="h-12 w-16" />
                              <div className="min-w-0">
                                <div className="truncate font-semibold text-slate-900" title={`${v.title} ${v.trim}`}>
                                  {v.title} {v.trim && <span className="font-medium text-slate-500">{v.trim}</span>}
                                </div>
                                <div className="truncate text-xs text-slate-500">
                                  {v.stockNumber && <>Stock #{v.stockNumber} · </>}
                                  {v.vin ? <span className="font-mono text-[11px]">{v.vin}</span> : !v.inInventory && <span className="italic">no longer in inventory</span>}
                                </div>
                                <div className="truncate text-[11px] text-slate-400">
                                  {v.dealerName}
                                  {v.lastViewed && <> · last viewed {ago(v.lastViewed)}</>}
                                  {v.status === 'SOLD' && <span className="ml-1 rounded bg-violet-50 px-1 font-bold text-violet-700">SOLD</span>}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700">{v.price != null ? money(v.price) : '—'}</td>
                          <td className="px-2 py-3 text-right font-bold tabular-nums text-cyan-800">{num(v.views)}</td>
                          <td className="px-2 py-3 text-right tabular-nums text-slate-700">{num(v.visitors)}</td>
                          <td className="px-2 py-3 text-right tabular-nums">
                            {v.repeatViewers > 0 ? <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-1.5 py-0.5 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20"><Repeat className="h-3 w-3" />{num(v.repeatViewers)}</span> : <span className="text-slate-400">0</span>}
                          </td>
                          <td className="px-2 py-3 text-right tabular-nums">
                            {v.contacts > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-600/20" title={`${v.calls} calls · ${v.whatsapp} WhatsApp`}>
                                {v.calls > 0 && <span className="inline-flex items-center gap-0.5"><Phone className="h-3 w-3" />{v.calls}</span>}
                                {v.whatsapp > 0 && <span className="inline-flex items-center gap-0.5"><MessageCircle className="h-3 w-3" />{v.whatsapp}</span>}
                              </span>
                            ) : <span className="text-slate-400">0</span>}
                          </td>
                          <td className="px-2 py-3 text-right tabular-nums">
                            {v.leads > 0 ? <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800 ring-1 ring-inset ring-violet-600/20">{num(v.leads)}</span> : <span className="text-slate-400">0</span>}
                          </td>
                          <td className="px-2 py-3">
                            <button type="button" onClick={() => setAreaOf(v)} title="See every area this car was viewed from" className="group block w-full min-w-0 text-left">
                              {v.topArea ? (
                                <AreaTag city={v.topArea.city} region={v.topArea.region} country={v.topArea.country} className="max-w-full group-hover:bg-teal-100" />
                              ) : (
                                <AreaTag className="max-w-full group-hover:bg-slate-200" />
                              )}
                              <span className="mt-0.5 block text-[11px] font-semibold text-teal-700 group-hover:underline">
                                {v.areaCount > 1 ? `+${v.areaCount - 1} more area${v.areaCount === 2 ? '' : 's'} →` : 'View areas →'}
                              </span>
                            </button>
                          </td>
                          <td className="px-2 py-3 pr-4">
                            <div className="flex items-center gap-2">
                              <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100">
                                <span className={cx('block h-full rounded-full bg-gradient-to-r', demandBar(v.demand))} style={{ width: `${v.demand}%` }} />
                              </span>
                              <span className={cx('w-7 shrink-0 text-right text-xs font-bold tabular-nums', v.demand >= 70 ? 'text-orange-600' : 'text-slate-900')}>{v.demand}</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {!!rows.length && (
                <div className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-500">
                  {num(rows.length)} vehicle{rows.length === 1 ? '' : 's'} · Demand score: views 1 point, unique visitors 3, repeat visitors 6, directions 5, call / WhatsApp 10, lead 20 — shown out of 100
                  relative to the top vehicle. Click an area to see every city, state and country a car was viewed from.
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
      {areaOf && <AreaDialog v={areaOf} query={pq} onClose={() => setAreaOf(null)} />}
    </div>
  );
}
