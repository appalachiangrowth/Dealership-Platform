'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Handshake, ImageIcon, Loader2, MapPin, Phone, Search, X } from 'lucide-react';
import Link from 'next/link';
import { API_URL, api } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { money } from '@/lib/format';
import { Button, ErrorBox, Loading, Pagination, cx } from '@/components/ui';
import { distanceText, placeText, RecommendModal, type Place, type RecommendVehicle } from '@/components/RecommendModal';

type Suggestion = { label: string; count: number; miles: number | null };
type Suggestions = { total: number; items: Suggestion[] };
type Found = RecommendVehicle & { vin: string; place: Place };
type Results = { located: boolean; total: number; page: number; pageSize: number; items: Found[] };

/** photos of other dealerships come from the API under their own address; links are used as they are */
const photoUrl = (u: string) => (u.startsWith('/') ? API_URL + u : u);

/**
 * Recommendations › find a vehicle at the other dealerships: suggestions on every key, then the vehicles nearest first.
 * The dealerships' names are not in the answers at all: only their place, distance and phone number.
 */
export function NetworkSearch({ term, onTerm, onSent }: { /** the search whose results are shown; '' = none */ term: string; onTerm: (t: string) => void; onSent: () => void }) {
  const [q, setQ] = useState(term);
  const [found, setFound] = useState<Suggestions | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const known = useRef(new Map<string, Suggestions>());
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const typed = q.trim().replace(/\s+/g, ' ');

  useEffect(() => {
    const n = ++seq.current;
    setActive(-1);
    setError('');
    const key = typed.toLowerCase();
    const cached = known.current.get(key);
    if (!key || cached) {
      setFound(cached || null);
      setBusy(false);
      return;
    }
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const r = await api<Suggestions>(`/dealer/recommendations/network/suggest?q=${encodeURIComponent(typed)}`);
        if (known.current.size > 100) known.current.clear();
        known.current.set(key, r);
        if (n === seq.current) setFound(r);
      } catch (e) {
        if (n === seq.current) setError((e as Error).message);
      } finally {
        if (n === seq.current) setBusy(false);
      }
    }, 120);
    return () => clearTimeout(t);
  }, [typed]);

  useEffect(() => {
    const out = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', out);
    return () => document.removeEventListener('mousedown', out);
  }, []);

  const go = (text: string) => {
    if (!text) return;
    setQ(text);
    setOpen(false);
    onTerm(text);
  };
  const items = found?.items || [];
  const showList = open && !!typed;

  return (
    <>
      <section aria-label="Find a vehicle" className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <label htmlFor={`${listId}-q`} className="font-semibold text-slate-900">
          Find a vehicle at another dealership
        </label>
        <div ref={box} className="relative mt-2">
          <Search className="pointer-events-none absolute left-3.5 top-3.5 h-5 w-5 text-slate-400" />
          <input
            id={`${listId}-q`}
            type="text"
            role="combobox"
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
            autoComplete="off"
            enterKeyHint="search"
            maxLength={120}
            value={q}
            placeholder="Year, make, model, trim or VIN"
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!items.length) return;
                e.preventDefault();
                setOpen(true);
                // -1 = the typed text itself
                setActive((a) => ((a + 1 + (e.key === 'ArrowDown' ? 1 : -1) + items.length + 1) % (items.length + 1)) - 1);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                go(active >= 0 && showList ? items[active].label : typed);
              } else if (e.key === 'Escape') setOpen(false);
            }}
            className="h-12 w-full rounded-lg border border-slate-300 pl-11 pr-12 text-base text-slate-900 outline-none placeholder:text-slate-500 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          />
          {busy ? (
            <Loader2 className="absolute right-3.5 top-3.5 h-5 w-5 animate-spin text-slate-400" />
          ) : (
            q && (
              <button
                type="button"
                aria-label="Clear search"
                className="absolute right-2 top-2 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                onClick={() => {
                  setQ('');
                  onTerm('');
                }}
              >
                <X className="h-5 w-5" />
              </button>
            )
          )}
          {showList && (found || error) && (
            <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
              {error ? (
                <p className="px-4 py-3 text-sm text-red-700">{error}</p>
              ) : !items.length ? (
                <p className="px-4 py-3 text-sm text-slate-500">No vehicle for sale at another dealership matches.</p>
              ) : (
                <ul id={listId} role="listbox" aria-label="Suggestions" className="max-h-96 overflow-y-auto py-1">
                  {items.map((s, i) => (
                    <li
                      key={s.label}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === active}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseMove={() => setActive(i)}
                      onClick={() => go(s.label)}
                      className={cx('flex cursor-pointer items-baseline justify-between gap-4 px-4 py-2.5', i === active && 'bg-blue-50')}
                    >
                      <span className="min-w-0 truncate font-medium text-slate-900">
                        <Marked text={s.label} q={typed} />
                      </span>
                      <span className="shrink-0 text-xs text-slate-500">
                        {s.count > 1 ? `${s.count} available${s.miles === null ? '' : `, nearest ${distanceText(s.miles)}`}` : s.miles === null ? '1 available' : distanceText(s.miles)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>
      {term && <NetworkResults key={term} term={term} onSent={onSent} />}
    </>
  );
}

/** the typed words in bold where a word of the suggestion starts with them */
function Marked({ text, q }: { text: string; q: string }) {
  const words = q.toLowerCase().split(' ').filter(Boolean);
  return (
    <>
      {text.split(/(\s+)/).map((w, i) => {
        const hit = words.filter((x) => w.toLowerCase().startsWith(x)).sort((a, b) => b.length - a.length)[0];
        return hit ? (
          <span key={i}>
            <b className="text-blue-800">{w.slice(0, hit.length)}</b>
            {w.slice(hit.length)}
          </span>
        ) : (
          w
        );
      })}
    </>
  );
}

function NetworkResults({ term, onSent }: { term: string; onSent: () => void }) {
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi<Results>(`/dealer/recommendations/network?q=${encodeURIComponent(term)}&page=${page}`);
  const [chosen, setChosen] = useState<Found | null>(null);
  if (error && !data) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <section aria-label="Search results" aria-busy={loading}>
      <h2 className="mb-1 text-base font-bold text-slate-900">
        {data.total} {data.total === 1 ? 'vehicle' : 'vehicles'} for “{term}”
      </h2>
      <p className="mb-3 text-sm text-slate-500">
        {data.located ? (
          'Nearest dealership first. Distances are approximate, in a straight line.'
        ) : (
          <>
            We do not know where your dealership is. To sort by distance, check your city, state and ZIP code, or set your map pin, in{' '}
            <Link href="/dealer/business" className="font-semibold text-blue-700 hover:underline">
              Business Details
            </Link>
            .
          </>
        )}
      </p>
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {!data.items.length && <p className="px-5 py-10 text-center text-sm text-slate-500">No vehicle for sale at another dealership matches.</p>}
        <ul className="divide-y divide-slate-100">
          {data.items.map((v) => (
            <li key={v.id} className="flex flex-col gap-4 p-4 sm:flex-row sm:p-5">
              <div className="flex aspect-[4/3] w-full shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 sm:w-44 sm:self-start">
                <Photo src={v.thumbnail} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="break-words text-base font-bold text-slate-900">{v.title}</h3>
                <p className="flex flex-wrap items-center gap-x-2 text-sm text-slate-600">
                  <b className="text-slate-900">{Number(v.price) > 0 ? money(v.price) : 'Contact for price'}</b>
                  {v.mileage ? <span>{v.mileage.toLocaleString('en-US')} mi</span> : null}
                  {v.stockNumber && <span>Stock #{v.stockNumber}</span>}
                </p>
                {v.vin && <p className="mt-0.5 break-all text-xs text-slate-500">VIN {v.vin}</p>}
                <p className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <span className="inline-flex items-center gap-1.5 text-slate-900">
                    <MapPin className="h-4 w-4 shrink-0 text-slate-500" />
                    <span>
                      <b>{distanceText(v.place.miles) || 'Distance unknown'}</b>
                      {placeText(v.place) && ` in ${placeText(v.place)}`}
                    </span>
                  </span>
                  {v.place.phone && (
                    <a href={`tel:${v.place.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1.5 font-semibold text-blue-700 hover:underline">
                      <Phone className="h-3.5 w-3.5" /> {v.place.phone}
                    </a>
                  )}
                </p>
              </div>
              <div className="shrink-0">
                <Button size="sm" onClick={() => setChosen(v)}>
                  <Handshake className="h-3.5 w-3.5" /> Recommend
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {data.total > data.pageSize && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      </div>
      <RecommendModal open={!!chosen} vehicle={chosen} onClose={() => setChosen(null)} onSent={onSent} />
    </section>
  );
}

export function Photo({ src }: { src: string }) {
  const [bad, setBad] = useState(false);
  if (!src || bad) return <ImageIcon className="h-6 w-6 text-slate-400" />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={photoUrl(src)} alt="" loading="lazy" className="h-full w-full object-cover" onError={() => setBad(true)} />;
}
