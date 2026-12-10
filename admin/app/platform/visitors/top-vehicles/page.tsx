'use client';

/**
 * Platform Admin › Visitor Intelligence › Top viewed vehicles (opened from the dashboard's "View more", not in the
 * sidebar). Which vehicles buyers want most, overall or per dealership: views, unique visitors, visitors who came back
 * to the car, call / WhatsApp clicks, leads and a demand score (backend GET /platform/visitors/top-vehicles).
 */
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, Eye, Flame, MessageCircle, Phone, Repeat, Search, Send, Users, X } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { Card, Empty, ErrorBox, Loading, Select, Spinner, cx } from '@/components/ui';
import { PeriodPicker, VehicleThumb } from '@/components/VisitorBits';
import { ago, money, num } from '@/lib/format';
import { DEFAULT_PERIOD, filtersHref, periodDates, periodLabel, periodQuery, readUrlFilters, writeUrlFilters, type Period } from '@/lib/visitors';

type SortKey = 'demand' | 'views' | 'visitors' | 'repeatViewers' | 'contacts' | 'leads' | 'price';
const COLS: { key: SortKey; label: string; title?: string }[] = [
  { key: 'price', label: 'Price' },
  { key: 'views', label: 'Views', title: 'Vehicle page views' },
  { key: 'visitors', label: 'Unique', title: 'Unique visitors who viewed it' },
  { key: 'repeatViewers', label: 'Repeat', title: 'Visitors who came back to this vehicle (views 30+ minutes apart)' },
  { key: 'contacts', label: 'Call / WA', title: 'Call and WhatsApp clicks while on this vehicle' },
  { key: 'leads', label: 'Leads', title: 'Inquiries about this vehicle' },
  { key: 'demand', label: 'Demand', title: 'Demand score 0–100 (views 1 · unique visitors 3 · repeat 6 · directions 5 · call / WhatsApp 10 · lead 20, relative to the top vehicle)' },
];

const demandTone = (d: number) => (d >= 70 ? 'bg-orange-500' : d >= 40 ? 'bg-amber-400' : d >= 15 ? 'bg-blue-400' : 'bg-slate-300');

export default function TopVehicles() {
  const [period, setPeriod] = useState<Period>(DEFAULT_PERIOD);
  const [tenantId, setTenantId] = useState('');
  const [ready, setReady] = useState(false);
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'demand', dir: -1 });
  useEffect(() => {
    const f = readUrlFilters();
    setPeriod(f.period);
    setTenantId(f.tenantId);
    setReady(true);
  }, []);
  useEffect(() => {
    if (ready) writeUrlFilters(period, tenantId);
  }, [ready, period, tenantId]);

  const { data, loading, error, reload } = useApi(ready ? `/platform/visitors/top-vehicles?${periodQuery(period)}&tenantId=${encodeURIComponent(tenantId)}&limit=500` : null);

  const rows = useMemo(() => {
    const t = term.trim().toLowerCase();
    const list = (data?.items || [])
      .map((x: any, i: number) => ({ ...x, rank: i + 1, contacts: x.calls + x.whatsapp }))
      .filter((x: any) => !t || [x.title, x.trim, x.stockNumber, x.vin, x.dealerName].some((s: string) => (s || '').toLowerCase().includes(t)));
    const val = (x: any) => (sort.key === 'demand' ? x.points : x[sort.key] ?? -1);
    return [...list].sort((a, b) => (val(a) - val(b)) * sort.dir || a.rank - b.rank);
  }, [data, term, sort]);

  const tot = data?.totals;
  const label = periodLabel(data?.range);
  const back = filtersHref('/platform/visitors', period, tenantId);
  const by = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: -1 }));

  return (
    <div className="pt-1">
      <Link href={back} className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-slate-900">
        <ArrowLeft className="h-4 w-4" /> Back to Visitor Intelligence
      </Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-extrabold tracking-tight text-slate-900">Top viewed vehicles</h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Which cars buyers want most: views, unique visitors, visitors who came back, call / WhatsApp clicks and leads.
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
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ['Vehicles viewed', tot.vehicles, Eye],
              ['Total views', tot.views, Eye],
              ['Shoppers (unique)', tot.visitors, Users],
              ['Call / WhatsApp', tot.contacts, Phone],
              ['Leads', tot.leads, Send],
            ].map(([l, v, Icon]: any) => (
              <div key={l} className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  <Icon className="h-3.5 w-3.5" /> {l}
                </div>
                <div className="mt-0.5 text-xl font-extrabold text-slate-900">{num(v)}</div>
              </div>
            ))}
          </div>

          <Card
            pad={false}
            title={
              <span className="inline-flex items-center gap-2">
                <Flame className="h-4 w-4 text-orange-500" /> Vehicle demand <span className="font-medium text-slate-400">· {label}</span>
                {loading && <Spinner className="h-3.5 w-3.5" />}
              </span>
            }
            actions={
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                  placeholder="Search model, stock #, VIN…"
                  className="w-64 rounded-lg border border-slate-300 py-1.5 pl-8 pr-7 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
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
              term ? <Empty title="No vehicle matches" desc="Try another model, stock number or VIN." /> : <Empty title="No vehicle page views in this period" desc="Pick a longer period or another dealership." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[10.5px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="w-10 px-3 py-2.5 text-center font-bold">#</th>
                      <th className="px-3 py-2.5 text-left font-bold">Vehicle</th>
                      {COLS.map((c) => (
                        <th key={c.key} className={cx('px-3 py-2.5 font-bold', c.key === 'demand' ? 'w-[170px] text-left' : 'text-right')} title={c.title}>
                          <button type="button" onClick={() => by(c.key)} className={cx('inline-flex items-center gap-0.5 uppercase hover:text-slate-900', sort.key === c.key && 'text-slate-900')}>
                            {c.label}
                            <ChevronDown className={cx('h-3 w-3 transition', sort.key === c.key ? 'opacity-100' : 'opacity-0', sort.key === c.key && sort.dir === 1 && 'rotate-180')} />
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((v: any) => (
                      <tr key={v.tenantId + v.vehicleId} className="hover:bg-slate-50/70">
                        <td className="px-3 py-3 text-center text-xs font-bold text-slate-400">{v.rank}</td>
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
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-slate-700">{v.price != null ? money(v.price) : '—'}</td>
                        <td className="px-3 py-3 text-right font-semibold tabular-nums text-slate-900">{num(v.views)}</td>
                        <td className="px-3 py-3 text-right tabular-nums text-slate-700">{num(v.visitors)}</td>
                        <td className="px-3 py-3 text-right tabular-nums text-slate-700">
                          {v.repeatViewers > 0 ? <span className="inline-flex items-center gap-1 font-semibold text-indigo-700"><Repeat className="h-3 w-3" />{num(v.repeatViewers)}</span> : '0'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-slate-700">
                          {v.contacts > 0 ? (
                            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700" title={`${v.calls} calls · ${v.whatsapp} WhatsApp`}>
                              {v.calls > 0 && <span className="inline-flex items-center gap-0.5"><Phone className="h-3 w-3" />{v.calls}</span>}
                              {v.whatsapp > 0 && <span className="inline-flex items-center gap-0.5"><MessageCircle className="h-3 w-3" />{v.whatsapp}</span>}
                            </span>
                          ) : '0'}
                        </td>
                        <td className={cx('px-3 py-3 text-right tabular-nums', v.leads > 0 ? 'font-semibold text-violet-700' : 'text-slate-700')}>{num(v.leads)}</td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2">
                            <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                              <span className={cx('block h-full rounded-full', demandTone(v.demand))} style={{ width: `${v.demand}%` }} />
                            </span>
                            <span className="w-8 text-right text-xs font-bold tabular-nums text-slate-900">{v.demand}</span>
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
                relative to the top vehicle.
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
