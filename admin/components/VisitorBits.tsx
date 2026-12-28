'use client';

/** Small pieces shared by the Visitor Intelligence pages: period picker, country tag, vehicle photo. */
import { useEffect, useState } from 'react';
import { Calendar, Car, MapPin } from 'lucide-react';
import { cx } from '@/components/ui';
import { mediaUrl } from '@/lib/api';
import { PERIODS, PERIODS_WITH_ALL, areaLabel, countryName, type Period, type RangeKey } from '@/lib/visitors';

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Today · Yesterday · Last 7 days · Last 30 days · Custom — every option is whole days, 12:00 AM → 12:00 AM.
 * Custom shows two dates and applies them with "Apply".
 */
export function PeriodPicker({ value, onChange, options, allTime }: { value: Period; onChange: (p: Period) => void; options?: RangeKey[]; allTime?: boolean }) {
  const all = allTime ? PERIODS_WITH_ALL : PERIODS;
  const list = options ? all.filter((p) => options.includes(p.key)) : all;
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  useEffect(() => {
    setFrom(value.from);
    setTo(value.to);
  }, [value.from, value.to]);
  const max = todayLocal();
  const ready = !!from && !!to;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label="Period" className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 shadow-sm">
        {list.map((p) => {
          const on = value.range === p.key;
          return (
            <button
              key={p.key}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                if (p.key === 'custom') {
                  const f = value.from || max;
                  const t = value.to || max;
                  onChange({ range: 'custom', from: f, to: t });
                } else onChange({ range: p.key, from: '', to: '' });
              }}
              className={cx('whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition', on ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900')}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      {value.range === 'custom' && (
        <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 py-1 shadow-sm">
          <Calendar className="h-4 w-4 text-slate-400" />
          <input type="date" value={from} max={to || max} onChange={(e) => setFrom(e.target.value)} aria-label="From" className="rounded px-1 text-xs text-slate-800 outline-none" />
          <span className="text-xs text-slate-400">to</span>
          <input type="date" value={to} min={from} max={max} onChange={(e) => setTo(e.target.value)} aria-label="To" className="rounded px-1 text-xs text-slate-800 outline-none" />
          <button
            type="button"
            disabled={!ready || (from === value.from && to === value.to)}
            onClick={() => onChange({ range: 'custom', from, to })}
            className="rounded-md bg-blue-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-40"
          >
            Apply
          </button>
        </div>
      )}
    </div>
  );
}

/** "US · United States" chip (flag emoji do not show on Windows, so the code is spelled out) */
export function CountryTag({ code, full = true, className }: { code?: string | null; full?: boolean; className?: string }) {
  return (
    <span className={cx('inline-flex min-w-0 items-center gap-1.5', className)} title={countryName(code)}>
      <span className={cx('inline-flex h-4 min-w-[1.6rem] shrink-0 items-center justify-center rounded px-1 text-[10px] font-bold tracking-wide', code ? 'bg-slate-800 text-white' : 'bg-slate-200 text-slate-500')}>
        {code || '??'}
      </span>
      {full && <span className="truncate">{countryName(code)}</span>}
    </span>
  );
}

/** a vehicle photo, or a car icon when there is none / it fails to load */
export function VehicleThumb({ src, alt, className }: { src?: string | null; alt: string; className?: string }) {
  const [bad, setBad] = useState(false);
  const url = src ? mediaUrl(src) : '';
  return (
    <span className={cx('flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 text-slate-400', className)}>
      {url && !bad ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={alt} loading="lazy" onError={() => setBad(true)} className="h-full w-full object-cover" />
      ) : (
        <Car className="h-1/2 w-1/2" />
      )}
    </span>
  );
}

/** teal "📍 Dallas, TX, US" area pill (falls back to "State, Country", "Country", "Unknown area") */
export function AreaTag({ city, region, country, className, extra }: { city?: string | null; region?: string | null; country?: string | null; className?: string; extra?: React.ReactNode }) {
  const known = !!(country || city || region);
  const label = areaLabel({ city, region, country });
  return (
    <span
      title={known ? `${label}${country ? ` (${countryName(country)})` : ''}` : 'Location not known for this visitor'}
      className={cx(
        'inline-flex min-w-0 max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset',
        known ? 'bg-teal-50 text-teal-800 ring-teal-600/20' : 'bg-slate-100 text-slate-500 ring-slate-400/20',
        className,
      )}
    >
      <MapPin className={cx('h-3 w-3 shrink-0', known ? 'text-teal-600' : 'text-slate-400')} />
      <span className="truncate">{label}</span>
      {extra}
    </span>
  );
}

/* ───────────────────────── KPI card (clickable, colour-coded) ───────────────────────── */

export type Accent = 'blue' | 'sky' | 'indigo' | 'cyan' | 'emerald' | 'amber' | 'rose' | 'orange';
/** full class names (Tailwind only keeps classes it can see written out) */
const ACCENT: Record<Accent, { bar: string; tint: string; icon: string; ring: string; label: string }> = {
  blue: { bar: 'border-t-blue-500', tint: 'from-blue-50', icon: 'bg-blue-100 text-blue-700', ring: 'ring-blue-500/40', label: 'text-blue-700' },
  sky: { bar: 'border-t-sky-500', tint: 'from-sky-50', icon: 'bg-sky-100 text-sky-700', ring: 'ring-sky-500/40', label: 'text-sky-700' },
  indigo: { bar: 'border-t-indigo-500', tint: 'from-indigo-50', icon: 'bg-indigo-100 text-indigo-700', ring: 'ring-indigo-500/40', label: 'text-indigo-700' },
  cyan: { bar: 'border-t-cyan-500', tint: 'from-cyan-50', icon: 'bg-cyan-100 text-cyan-700', ring: 'ring-cyan-500/40', label: 'text-cyan-700' },
  emerald: { bar: 'border-t-emerald-500', tint: 'from-emerald-50', icon: 'bg-emerald-100 text-emerald-700', ring: 'ring-emerald-500/40', label: 'text-emerald-700' },
  amber: { bar: 'border-t-amber-500', tint: 'from-amber-50', icon: 'bg-amber-100 text-amber-700', ring: 'ring-amber-500/40', label: 'text-amber-700' },
  rose: { bar: 'border-t-rose-500', tint: 'from-rose-50', icon: 'bg-rose-100 text-rose-700', ring: 'ring-rose-500/40', label: 'text-rose-700' },
  orange: { bar: 'border-t-orange-500', tint: 'from-orange-50', icon: 'bg-orange-100 text-orange-700', ring: 'ring-orange-500/40', label: 'text-orange-700' },
};

export function Kpi({
  label, value, sub, icon, accent, onClick, hint, active,
}: { label: React.ReactNode; value: React.ReactNode; sub?: React.ReactNode; icon: React.ReactNode; accent: Accent; onClick: () => void; hint: string; active?: boolean }) {
  const a = ACCENT[accent];
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={!!active}
      title={active ? 'Filter applied — click again to clear' : hint}
      className={cx(
        'group flex h-full cursor-pointer flex-col rounded-2xl border border-t-4 bg-gradient-to-b to-white to-60% p-4 text-left shadow-sm transition duration-200',
        'hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2',
        'border-x-slate-200 border-b-slate-200',
        a.bar, a.tint,
        active && cx('ring-2 shadow-md', a.ring),
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className={cx('text-[11px] font-bold uppercase leading-tight tracking-wide', active ? a.label : 'text-slate-600')}>{label}</span>
        <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', a.icon)}>{icon}</span>
      </div>
      <div className="mt-1 text-[28px] font-extrabold leading-none tracking-tight text-slate-900">{value}</div>
      {sub && <div className="mt-2 text-xs leading-snug text-slate-500">{sub}</div>}
      <div className={cx('mt-auto pt-2 text-[11px] font-semibold transition', a.label, active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100')}>
        {active ? '✓ Filter applied · click to clear' : `${hint} →`}
      </div>
    </button>
  );
}


/** who a visitor is across ALL dealerships (Platform Admin only; backend activity.identity.ts) */
export type VisitorIdentity = {
  name: string | null;
  phone: string | null;
  email: string | null;
  via: 'lead' | 'device' | 'contact';
  dealers: { tenantId: string; name: string }[];
};

/** the name to show: this site's lead, else the person recognized on another dealer's site */
export function identityName(lead?: { name?: string | null; phone?: string | null; email?: string | null } | null, identity?: VisitorIdentity | null): string | null {
  if (lead) return lead.name || lead.phone || lead.email || 'Lead';
  if (identity) return identity.name || identity.phone || identity.email || 'Lead';
  return null;
}

/** "Lead by Blue Motors" · "Lead by Peerless" … one badge per dealership the person sent an inquiry to */
export function LeadByTags({ identity, size = 'sm', className }: { identity?: VisitorIdentity | null; size?: 'sm' | 'md'; className?: string }) {
  if (!identity?.dealers?.length) return null;
  const how =
    identity.via === 'device'
      ? 'Recognized on this site from the same device and network used on another dealer\'s site'
      : identity.via === 'contact'
        ? 'Recognized from the same e-mail / phone on inquiries at other dealerships'
        : 'Sent an inquiry';
  return (
    <span className={cx('inline-flex flex-wrap items-center gap-1', className)}>
      {identity.dealers.map((d) => (
        <span
          key={d.tenantId}
          title={`${how} · Lead at ${d.name}`}
          className={cx(
            'inline-flex items-center whitespace-nowrap rounded-full bg-emerald-50 font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20',
            size === 'md' ? 'px-2 py-0.5 text-[11px]' : 'px-1.5 py-px text-[10px]',
          )}
        >
          Lead by {d.name}
        </span>
      ))}
    </span>
  );
}
