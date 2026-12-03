'use client';

/**
 * Platform Admin › Visitor Intelligence — website visitors and inquiries across every dealership
 * (backend GET /platform/visitors/overview and /platform/visitors/feed; data from the websites' activity tracker).
 *
 * The six KPI cards are shortcuts: a click sets the matching Live activity stream filters (or, for the conversion
 * rate, jumps to the Dealership breakdown), scrolls there and briefly highlights it. Clicking the active card again,
 * or "Reset filters", restores the default stream.
 */
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ArrowDown, Car, Check, ChevronDown, Eye, FileText, Filter, Link2, MapPin, MessageCircle, Phone, RefreshCw, RotateCcw, Search, Send, Target, UserCheck, Users, X } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { Card, Empty, ErrorBox, Loading, PageHeader, Pagination, Select, Table, Td, cx } from '@/components/ui';
import { ago, dateTime, num } from '@/lib/format';

/** every event type: label, badge tone, icon */
const EVENTS: Record<string, { label: string; tone: string; icon?: React.ElementType }> = {
  PAGE_VIEW: { label: 'Page view', tone: 'slate', icon: Eye },
  VIEW_VDP: { label: 'Vehicle view', tone: 'blue', icon: Car },
  SCROLL_DEPTH: { label: 'Scroll depth', tone: 'slate' },
  TIME_SPENT: { label: 'Time spent', tone: 'slate' },
  WHATSAPP_CLICK: { label: 'WhatsApp click', tone: 'green', icon: MessageCircle },
  CALL_CLICK: { label: 'Call click', tone: 'green', icon: Phone },
  GET_DIRECTIONS: { label: 'Get Directions', tone: 'sky', icon: MapPin },
  FORM_START: { label: 'Form started', tone: 'amber', icon: FileText },
  LEAD_SUBMITTED: { label: 'Inquiry sent', tone: 'violet', icon: Send },
};
const TONE: Record<string, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-500/20',
  blue: 'bg-blue-50 text-blue-700 ring-blue-600/20',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  sky: 'bg-sky-50 text-sky-700 ring-sky-600/25',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  violet: 'bg-violet-50 text-violet-700 ring-violet-600/20',
};

function EventBadge({ type }: { type: string }) {
  const e = EVENTS[type] || { label: type, tone: 'slate' };
  const Icon = e.icon;
  return (
    <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset', TONE[e.tone] || TONE.slate)}>
      {Icon && <Icon className="h-3 w-3" />}
      {e.label}
    </span>
  );
}

/** Event Type filter: grouped choices first (value = one type or a comma list the backend understands), then single events */
const EVENT_FILTERS: [string, string][] = [
  ['PAGE_VIEW', 'Page views'],
  ['VIEW_VDP', 'Vehicle page views'],
  ['WHATSAPP_CLICK,CALL_CLICK', 'WhatsApp / Call clicks'],
  ['GET_DIRECTIONS', 'Get Directions'],
  ['FORM_START,LEAD_SUBMITTED', 'Lead / Form submissions'],
  ['SCROLL_DEPTH', 'Scroll depth'],
  ['TIME_SPENT', 'Time spent'],
];
const EVENT_SINGLE: [string, string][] = [
  ['WHATSAPP_CLICK', 'WhatsApp clicks only'],
  ['CALL_CLICK', 'Call clicks only'],
  ['FORM_START', 'Forms started only'],
  ['LEAD_SUBMITTED', 'Inquiries sent only'],
];
const EVENT_FILTER_LABEL = Object.fromEntries([...EVENT_FILTERS, ...EVENT_SINGLE]);
const LINKED_LABEL: Record<string, string> = { lead: 'Linked to lead', anonymous: 'Anonymous only' };
const RANGE_LABEL: Record<string, string> = { '1': 'Last 24 hours', '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days' };

const duration = (sec: number) => (sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`);

function Detail({ e }: { e: any }) {
  if (e.eventType === 'SCROLL_DEPTH') return <>{e.scrollDepth ?? 0}%</>;
  if (e.eventType === 'TIME_SPENT') return <>{duration(e.durationSec || 0)}</>;
  if (e.eventType === 'GET_DIRECTIONS')
    return (
      <>
        <div className="truncate font-medium text-slate-700" title={e.detail || undefined}>
          {e.detail || 'Directions to the dealership'}
        </div>
        {e.vehicleTitle && (
          <div className="truncate text-[11px] text-slate-500">
            <Car className="-mt-0.5 mr-1 inline h-3 w-3" />
            while viewing {e.vehicleTitle}
          </div>
        )}
        {!e.vehicleTitle && e.pagePath && <div className="truncate text-[11px] text-slate-400">from {e.pagePath}</div>}
      </>
    );
  return <>{e.vehicleTitle || e.pagePath || ''}</>;
}

/** stream filters the KPI cards control */
type StreamFilters = { eventType: string; linked: string; range: string };
const NO_FILTERS: StreamFilters = { eventType: '', linked: '', range: '' };
type KpiKey = 'visitors24' | 'visitors7' | 'vdp' | 'contacts' | 'leads' | 'conversion';

/** a KPI card that filters the stream: hover lift + hint, active ring */
function KpiCard({
  label,
  value,
  sub,
  icon,
  active,
  hint,
  onClick,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  icon: React.ReactNode;
  active: boolean;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={active ? 'Active filter — click again to clear' : hint}
      className={cx(
        'group flex h-full w-full cursor-pointer flex-col rounded-2xl border bg-white p-5 text-left shadow-sm transition duration-200',
        'hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40',
        active ? 'border-blue-600 bg-blue-50/40 ring-2 ring-blue-600/15' : 'border-slate-200 hover:border-slate-300',
      )}
    >
      <div className="flex w-full items-center justify-between">
        <span className={cx('text-xs font-semibold uppercase tracking-wide', active ? 'text-blue-700' : 'text-slate-500')}>{label}</span>
        <span className={cx('transition', active ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-500')}>{icon}</span>
      </div>
      <div className="mt-2 text-2xl font-extrabold text-slate-900">{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
      <div
        className={cx(
          'mt-auto flex items-center gap-1 pt-3 text-[11px] font-semibold transition',
          active ? 'text-blue-700' : 'text-slate-400 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
        )}
      >
        {active ? (
          <>
            <Check className="h-3 w-3" /> Filter applied · click to clear
          </>
        ) : (
          <>
            {hint} <ArrowDown className="h-3 w-3" />
          </>
        )}
      </div>
    </button>
  );
}

/** one website visitor (GET /platform/visitors/list) */
type VisitorOpt = {
  tenantId: string;
  dealerName: string;
  visitorId: string;
  events?: number;
  firstSeen?: string;
  lastSeen?: string;
  deviceType?: string | null;
  lead: { id: string; name: string; phone?: string; email?: string } | null;
};
const shortId = (id: string) => `${id.slice(0, 12)}…`;
const visitorLabel = (v: VisitorOpt) => (v.lead ? v.lead.name || v.lead.phone || v.lead.email || 'Lead' : `Anonymous (${shortId(v.visitorId)})`);

/**
 * Visitor filter: searchable, scrollable list of the unique visitors of the chosen dealership (or of every dealership),
 * most recently active first. Search matches the visitor id and the linked lead's name / phone / email.
 */
function VisitorPicker({ dealer, value, onChange }: { dealer: string; value: VisitorOpt | null; onChange: (v: VisitorOpt | null) => void }) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setTimeout(() => setQ(term.trim()), 300);
    return () => clearTimeout(id);
  }, [term]);
  // a new dealership = a new list, searched from scratch
  useEffect(() => {
    setTerm('');
    setQ('');
  }, [dealer]);
  const list = useApi<{ total: number; items: VisitorOpt[] }>(
    open ? `/platform/visitors/list?tenantId=${encodeURIComponent(dealer)}&q=${encodeURIComponent(q)}&limit=500` : null,
    [open],
  );
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const pick = (v: VisitorOpt | null) => {
    onChange(v);
    setOpen(false);
  };
  const items = list.data?.items || [];

  return (
    <div ref={box} className="relative">
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cx(
            'inline-flex h-[38px] w-60 items-center gap-2 border bg-white px-3 text-left text-sm shadow-sm',
            value ? 'rounded-l-lg border-violet-300 text-violet-800 ring-1 ring-inset ring-violet-200' : 'rounded-lg border-slate-300 text-slate-700',
          )}
          title={value ? `${visitorLabel(value)} · ${value.visitorId}` : 'Filter the stream by visitor'}
        >
          <Users className="h-4 w-4 shrink-0 text-slate-400" />
          <span className="min-w-0 flex-1 truncate">{value ? visitorLabel(value) : 'Any visitor'}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        </button>
        {value && (
          <button
            type="button"
            onClick={() => pick(null)}
            title="Clear — show all visitors"
            aria-label="Clear visitor filter"
            className="inline-flex h-[38px] items-center rounded-r-lg border border-l-0 border-violet-300 bg-violet-50 px-2 text-violet-700 hover:bg-violet-100"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-[24rem] max-w-[90vw] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-100 p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                autoFocus
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder="Search name, phone, email or visitor id…"
                className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
              />
            </div>
          </div>
          <ul role="listbox" className="max-h-80 overflow-y-auto py-1">
            <li>
              <button type="button" role="option" aria-selected={!value} onClick={() => pick(null)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50">
                <span className="flex-1 font-semibold text-slate-800">Any visitor</span>
                {!value && <Check className="h-4 w-4 text-blue-600" />}
              </button>
            </li>
            {list.loading && !list.data ? (
              <li className="px-3 py-4 text-center text-xs text-slate-500">Loading visitors…</li>
            ) : list.error ? (
              <li className="px-3 py-4 text-center text-xs text-red-600">{list.error}</li>
            ) : !items.length ? (
              <li className="px-3 py-4 text-center text-xs text-slate-500">{q ? 'No visitor matches this search.' : 'No visitors yet for this selection.'}</li>
            ) : (
              items.map((v) => {
                const on = !!value && value.visitorId === v.visitorId && value.tenantId === v.tenantId;
                return (
                  <li key={`${v.tenantId}|${v.visitorId}`}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={on}
                      onClick={() => pick(v)}
                      className={cx('flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-slate-50', on && 'bg-violet-50')}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className={cx('truncate text-sm font-medium', v.lead ? 'text-violet-800' : 'text-slate-800')}>{visitorLabel(v)}</span>
                          {v.lead && <span className="shrink-0 rounded bg-violet-100 px-1 text-[9px] font-bold uppercase text-violet-700">Lead</span>}
                        </div>
                        <div className="truncate text-xs text-slate-500">
                          {!dealer && <>{v.dealerName} · </>}
                          {num(v.events || 0)} events{v.lastSeen && <> · last seen {ago(v.lastSeen)}</>}
                          {v.deviceType && <> · {v.deviceType}</>}
                        </div>
                        {v.lead && v.lead.phone && v.lead.name && <div className="truncate text-[11px] text-slate-400">{v.lead.phone}</div>}
                      </div>
                      {on && <Check className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          {!!list.data && (
            <div className="border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-500">
              {list.data.total > items.length ? `Showing the ${num(items.length)} most recent of ${num(list.data.total)} visitors — search to find others.` : `${num(list.data.total)} visitor${list.data.total === 1 ? '' : 's'}`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function LiveStream({
  tenantId,
  dealerships,
  filters,
  onFilters,
  onReset,
  resetKey,
}: {
  tenantId: string;
  dealerships: { id: string; name: string }[];
  filters: StreamFilters;
  /** a filter changed by hand (the KPI card highlight is dropped) */
  onFilters: (f: StreamFilters) => void;
  onReset: () => void;
  /** changes when a KPI card or "Reset filters" sets the stream: the visitor filter and page start over */
  resetKey: number;
}) {
  const [dealer, setDealer] = useState(tenantId);
  const [visitor, setVisitor] = useState<VisitorOpt | null>(null);
  const [page, setPage] = useState(1);
  const [live, setLive] = useState(true);
  const { eventType, linked, range } = filters;
  useEffect(() => {
    setDealer(tenantId);
    setVisitor(null);
    setPage(1);
  }, [tenantId, resetKey]);
  const chooseVisitor = (v: VisitorOpt | null) => {
    setVisitor(v);
    setPage(1);
  };
  const set = (patch: Partial<StreamFilters>) => {
    onFilters({ ...filters, ...patch });
    setPage(1);
  };
  // a chosen visitor belongs to one dealership — filter on both, also when "All dealers" is selected
  const feedTenant = dealer || visitor?.tenantId || '';
  const { data, loading, error, reload } = useApi(
    `/platform/visitors/feed?tenantId=${encodeURIComponent(feedTenant)}&visitorId=${encodeURIComponent(visitor?.visitorId || '')}&eventType=${encodeURIComponent(eventType)}&linked=${linked}&days=${range}&page=${page}&pageSize=25`,
  );
  useEffect(() => {
    if (!live || page !== 1) return;
    const t = setInterval(() => void reload(), 15000);
    return () => clearInterval(t);
  }, [live, page, reload]);

  const filtered = !!(eventType || linked || range);
  const what = [eventType && (EVENT_FILTER_LABEL[eventType] || eventType), LINKED_LABEL[linked]].filter(Boolean).join(' · ') || 'All events';

  return (
    <Card
      pad={false}
      title={
        <span className="inline-flex items-center gap-2">
          <Activity className="h-4 w-4" /> Live activity stream
          {live && page === 1 && <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" title="Refreshes every 15 seconds" />}
        </span>
      }
      actions={
        <>
          <Select value={dealer} onChange={(e) => { setDealer(e.target.value); setVisitor(null); setPage(1); }} className="w-44!">
            <option value="">All dealers</option>
            {dealerships.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
          <VisitorPicker dealer={dealer} value={visitor} onChange={chooseVisitor} />
          <Select
            value={eventType}
            onChange={(e) => set({ eventType: e.target.value })}
            className={cx('w-56!', eventType && 'border-blue-300 text-blue-800 ring-1 ring-inset ring-blue-200')}
            aria-label="Event type"
          >
            <option value="">All event types</option>
            {EVENT_FILTERS.map(([k, l]) => (
              <option key={k} value={k}>{l}</option>
            ))}
            <optgroup label="Single events">
              {EVENT_SINGLE.map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </optgroup>
          </Select>
          <Select
            value={linked}
            onChange={(e) => set({ linked: e.target.value })}
            className={cx('w-40!', linked && 'border-blue-300 text-blue-800 ring-1 ring-inset ring-blue-200')}
            aria-label="Visitors"
          >
            <option value="">All visitors</option>
            <option value="lead">Linked to lead</option>
            <option value="anonymous">Anonymous only</option>
          </Select>
          <Select
            value={range}
            onChange={(e) => set({ range: e.target.value })}
            className={cx('w-36!', range && 'border-blue-300 text-blue-800 ring-1 ring-inset ring-blue-200')}
            aria-label="Time range"
          >
            <option value="">Any time</option>
            {Object.entries(RANGE_LABEL).map(([k, l]) => (
              <option key={k} value={k}>{l}</option>
            ))}
          </Select>
          <button
            type="button"
            onClick={() => setLive(!live)}
            className={cx('inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ring-1 ring-inset', live ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20' : 'bg-white text-slate-600 ring-slate-300')}
          >
            <RefreshCw className="h-3.5 w-3.5" /> {live ? 'Live' : 'Paused'}
          </button>
        </>
      }
    >
      {filtered && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5 text-sm">
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs text-slate-600 ring-1 ring-inset ring-blue-200">
            <Filter className="h-3.5 w-3.5 text-blue-600" />
            <span>Filtered by:</span>
            <b className="truncate font-semibold text-slate-900">{what}</b>
            <span className="text-slate-500">({RANGE_LABEL[range] || 'Any time'})</span>
          </span>
          {data && <span className="text-xs text-slate-500">{num(data.total)} event{data.total === 1 ? '' : 's'}</span>}
          <button
            type="button"
            onClick={onReset}
            className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-white hover:text-slate-900 hover:ring-1 hover:ring-inset hover:ring-slate-200"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset filters
          </button>
        </div>
      )}
      {loading && !data ? (
        <Loading />
      ) : error ? (
        <div className="p-4"><ErrorBox error={error} retry={reload} /></div>
      ) : (
        <>
          {visitor && (
            <div className="flex flex-wrap items-center gap-2 border-b border-violet-100 bg-violet-50 px-5 py-2 text-sm text-violet-900">
              <Users className="h-4 w-4" />
              <span className="min-w-0 flex-1">
                Only <b>{visitorLabel(visitor)}</b>
                <span className="text-violet-700"> · {visitor.dealerName}</span>
                <span className="ml-1 font-mono text-[11px] text-violet-500">{visitor.visitorId}</span>
                {data && <span className="text-violet-700"> · {num(data.total)} event{data.total === 1 ? '' : 's'}</span>}
              </span>
              <button type="button" onClick={() => chooseVisitor(null)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-violet-800 hover:bg-violet-100">
                <X className="h-3.5 w-3.5" /> Clear
              </button>
            </div>
          )}
          <Table
            head={['When', 'Dealership', 'Event', 'Detail', 'Visitor', 'Device / place']}
            empty={
              !data?.items.length &&
              (filtered || visitor ? (
                <Empty title="No matching activity" desc="Nothing matches these filters yet — try a longer time range or reset the filters." />
              ) : (
                <Empty title="No activity yet" desc="Events appear here as soon as visitors browse the dealer websites." />
              ))
            }
          >
            {data?.items.map((e: any) => (
              <tr key={e.id} className="hover:bg-slate-50">
                <Td className="whitespace-nowrap text-xs text-slate-500">
                  <span title={dateTime(e.createdAt)}>{ago(e.createdAt)}</span>
                </Td>
                <Td>
                  <Link className="text-sm hover:underline" href={`/platform/dealers/${e.tenantId}`}>{e.tenant?.name || e.tenantId}</Link>
                </Td>
                <Td><EventBadge type={e.eventType} /></Td>
                <Td className="max-w-[280px] truncate text-xs text-slate-600"><Detail e={e} /></Td>
                <Td>
                  {e.lead ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700 ring-1 ring-inset ring-violet-600/20">
                      <Link2 className="h-3 w-3" /> Linked to lead · {e.lead.name}
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 ring-1 ring-inset ring-slate-500/20">Anonymous</span>
                  )}
                  {visitor ? (
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">{String(e.visitorId).slice(0, 16)}…</div>
                  ) : (
                    <button
                      type="button"
                      title="Show only this visitor's activity"
                      onClick={() => chooseVisitor({ tenantId: e.tenantId, dealerName: e.tenant?.name || e.tenantId, visitorId: e.visitorId, lead: e.lead ? { id: e.lead.id, name: e.lead.name } : null })}
                      className="mt-0.5 block font-mono text-[10px] text-slate-400 hover:text-violet-700 hover:underline"
                    >
                      {String(e.visitorId).slice(0, 16)}…
                    </button>
                  )}
                </Td>
                <Td className="text-xs text-slate-500">
                  {e.deviceType || '—'}
                  {(e.city || e.region) && <div>{[e.city, e.region].filter(Boolean).join(', ')}</div>}
                </Td>
              </tr>
            ))}
          </Table>
          {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </>
      )}
    </Card>
  );
}

export default function VisitorIntelligence() {
  const [days, setDays] = useState('7');
  const [tenantId, setTenantId] = useState('');
  const { data, loading, error, reload } = useApi(`/platform/visitors/overview?days=${days}&tenantId=${tenantId}`);
  const k = data?.kpis;
  const period = RANGE_LABEL[days]?.replace('Last ', '') || `${days} days`;

  const [filters, setFilters] = useState<StreamFilters>(NO_FILTERS);
  const [activeKpi, setActiveKpi] = useState<KpiKey | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [pulse, setPulse] = useState<'stream' | 'breakdown' | null>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const breakdownRef = useRef<HTMLDivElement>(null);
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (pulseTimer.current && clearTimeout(pulseTimer.current)), []);

  /** smooth-scroll to a section and give it a short highlight pulse */
  const reveal = useCallback((target: 'stream' | 'breakdown') => {
    const el = (target === 'stream' ? streamRef : breakdownRef).current;
    requestAnimationFrame(() => el?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    setPulse(target);
    if (pulseTimer.current) clearTimeout(pulseTimer.current);
    pulseTimer.current = setTimeout(() => setPulse(null), 1600);
  }, []);

  const resetStream = useCallback(() => {
    setFilters(NO_FILTERS);
    setActiveKpi(null);
    setResetKey((n) => n + 1);
  }, []);

  /** KPI card → the matching stream filters (the stream's range follows the card's own period) */
  const pick = (key: KpiKey) => {
    if (activeKpi === key) {
      resetStream();
      return;
    }
    setActiveKpi(key);
    if (key === 'conversion') {
      reveal('breakdown');
      return;
    }
    const map: Record<Exclude<KpiKey, 'conversion'>, StreamFilters> = {
      visitors24: { eventType: '', linked: '', range: '1' },
      visitors7: { eventType: '', linked: '', range: '7' },
      vdp: { eventType: 'VIEW_VDP', linked: '', range: days },
      contacts: { eventType: 'WHATSAPP_CLICK,CALL_CLICK', linked: '', range: days },
      leads: { eventType: '', linked: 'lead', range: days },
    };
    setFilters(map[key]);
    setResetKey((n) => n + 1);
    reveal('stream');
  };

  const pulseCls = (t: 'stream' | 'breakdown') =>
    cx('scroll-mt-20 rounded-2xl transition-shadow duration-700', pulse === t ? 'shadow-[0_0_0_4px_rgba(37,99,235,0.18)]' : 'shadow-[0_0_0_0_rgba(37,99,235,0)]');

  return (
    <>
      <PageHeader
        title="Visitor Intelligence"
        desc="Website visitors, vehicle views and inquiries across every dealership."
        actions={
          <>
            <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="w-56!">
              <option value="">All dealerships</option>
              {data?.dealerships.map((d: any) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
            <Select value={days} onChange={(e) => setDays(e.target.value)} className="w-36!">
              {Object.entries(RANGE_LABEL).map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </Select>
          </>
        }
      />
      {loading && !data ? (
        <Loading />
      ) : error ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data ? null : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <KpiCard
              label="Visitors (24 h)"
              value={num(k.visitors.h24)}
              sub={`${num(k.events.today)} events today`}
              icon={<Users className="h-5 w-5" />}
              active={activeKpi === 'visitors24'}
              hint="Click to filter stream"
              onClick={() => pick('visitors24')}
            />
            <KpiCard
              label="Visitors (7 days)"
              value={num(k.visitors.d7)}
              sub={`${num(k.visitors.d30)} in 30 days`}
              icon={<Users className="h-5 w-5" />}
              active={activeKpi === 'visitors7'}
              hint="Click to filter stream"
              onClick={() => pick('visitors7')}
            />
            <KpiCard
              label="Vehicle page views"
              value={num(k.vdpViews)}
              sub={period}
              icon={<Eye className="h-5 w-5" />}
              active={activeKpi === 'vdp'}
              hint="Click to filter stream"
              onClick={() => pick('vdp')}
            />
            <KpiCard
              label="WhatsApp / call clicks"
              value={num(k.whatsappClicks + k.callClicks)}
              sub={
                <>
                  <MessageCircle className="-mt-0.5 inline h-3 w-3" /> {num(k.whatsappClicks)} · <Phone className="-mt-0.5 inline h-3 w-3" /> {num(k.callClicks)} · {period}
                </>
              }
              icon={<Phone className="h-5 w-5" />}
              active={activeKpi === 'contacts'}
              hint="Click to filter stream"
              onClick={() => pick('contacts')}
            />
            <KpiCard
              label="Identified leads"
              value={num(k.identifiedLeads)}
              sub={`inquiries linked to a visit · ${period}`}
              icon={<UserCheck className="h-5 w-5" />}
              active={activeKpi === 'leads'}
              hint="Click to filter stream"
              onClick={() => pick('leads')}
            />
            <KpiCard
              label="Conversion rate"
              value={`${k.conversionRate}%`}
              sub={`identified leads ÷ ${num(k.visitors.range)} visitors`}
              icon={<Target className="h-5 w-5" />}
              active={activeKpi === 'conversion'}
              hint="Click to compare dealerships"
              onClick={() => pick('conversion')}
            />
          </div>

          <div className="mb-6 grid gap-6 xl:grid-cols-3">
            <div ref={breakdownRef} className={cx(pulseCls('breakdown'), 'xl:col-span-2')}>
              <Card
                title={`Dealership breakdown — ${period}`}
                pad={false}
                className={cx('h-full transition-colors duration-500', activeKpi === 'conversion' && 'border-blue-300')}
              >
                <Table
                  head={['Dealership', 'Visitors', 'VDP views', 'Directions', 'Leads captured', 'Conversion %', 'Last active']}
                  empty={!data.dealers.length && <Empty title="No visitor activity yet" desc="Numbers appear once the websites with the new tracker get visits." />}
                >
                  {data.dealers.map((d: any) => (
                    <tr key={d.tenantId} className="hover:bg-slate-50">
                      <Td>
                        <Link href={`/platform/dealers/${d.tenantId}`} className="font-semibold text-slate-900 hover:underline">{d.name}</Link>
                        <div className="text-xs text-slate-400">{d.dealerSlug}</div>
                      </Td>
                      <Td>{num(d.visitors)}</Td>
                      <Td>{num(d.vdpViews)}</Td>
                      <Td>
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3 w-3 text-sky-600" />
                          {num(d.directionsClicks ?? 0)}
                        </span>
                      </Td>
                      <Td>
                        {num(d.leads)}
                        {d.identifiedLeads > 0 && <span className="text-xs text-slate-500"> ({num(d.identifiedLeads)} linked)</span>}
                      </Td>
                      <Td>
                        <div className="flex items-center gap-2">
                          <span className={cx('w-12 text-right font-semibold', activeKpi === 'conversion' && 'text-blue-700')}>{d.conversion}%</span>
                          <span className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
                            <span className="block h-full rounded-full bg-blue-600" style={{ width: `${Math.min(100, d.conversion * 10)}%` }} />
                          </span>
                        </div>
                      </Td>
                      <Td className="text-xs text-slate-500">{d.lastActive ? ago(d.lastActive) : '—'}</Td>
                    </tr>
                  ))}
                </Table>
              </Card>
            </div>
            <Card title={<span className="inline-flex items-center gap-2"><Car className="h-4 w-4" /> Top viewed vehicles</span>}>
              {!data.topVehicles.length ? (
                <p className="text-sm text-slate-500">No vehicle page views in this period.</p>
              ) : (
                <ol className="space-y-3">
                  {data.topVehicles.map((v: any, i: number) => (
                    <li key={v.tenantId + v.vehicleId} className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-600">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-slate-900">{v.title || v.vehicleId}</div>
                        <div className="text-xs text-slate-500">{v.dealerName}</div>
                      </div>
                      <div className="text-right text-xs">
                        <div className="font-bold text-slate-900">{num(v.views)}</div>
                        <div className="text-slate-400">{num(v.visitors)} visitors</div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </Card>
          </div>

          <div ref={streamRef} className={pulseCls('stream')}>
            <LiveStream
              tenantId={tenantId}
              dealerships={data.dealerships}
              filters={filters}
              onFilters={(f) => {
                setFilters(f);
                setActiveKpi(null);
              }}
              onReset={resetStream}
              resetKey={resetKey}
            />
          </div>
        </>
      )}
    </>
  );
}
