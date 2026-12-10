'use client';

/** Small pieces shared by the Visitor Intelligence pages: period picker, country tag, vehicle photo. */
import { useEffect, useState } from 'react';
import { Calendar, Car } from 'lucide-react';
import { cx } from '@/components/ui';
import { mediaUrl } from '@/lib/api';
import { PERIODS, countryName, type Period, type RangeKey } from '@/lib/visitors';

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Today · Yesterday · Last 7 days · Last 30 days · Custom — every option is whole days, 12:00 AM → 12:00 AM.
 * Custom shows two dates and applies them with "Apply".
 */
export function PeriodPicker({ value, onChange, options }: { value: Period; onChange: (p: Period) => void; options?: RangeKey[] }) {
  const list = options ? PERIODS.filter((p) => options.includes(p.key)) : PERIODS;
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
