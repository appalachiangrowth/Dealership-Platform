'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { brandRun, onBrandingChange } from '@/lib/branding';
import { useRouter } from 'next/navigation';
import { ArrowUpDown, Car, ChevronDown, FileSignature, Handshake, ImageIcon, Plus, Search, Star, Trash2, Upload } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from '@/components/toast';
import { Button, ErrorBox, Input, LinkButton, Loading, Modal, PageHeader, Pagination, cx } from '@/components/ui';
import { money, vehicleName } from '@/lib/format';
import { FacebookIcon } from '@/lib/facebook';
import { mpMissing } from '@/lib/marketplace';
import { FbPostModal } from '@/components/fb/FbPostModal';
import { RecommendModal, toRecommend } from '@/components/RecommendModal';


type Issue = { field: string; label: string; msg: string };

const WEBSITE: Record<string, [string, string]> = {
  PUBLISHED: ['For sale', 'bg-emerald-50 text-emerald-700 ring-emerald-200'],
  DRAFT: ['Draft', 'bg-slate-100 text-slate-600 ring-slate-200'],
  SOLD: ['Sold', 'bg-blue-50 text-blue-700 ring-blue-200'],
};

/** "CarGurus ready" / "CarGurus: N issues" (click → editor on the first field to fix) / "Not on CarGurus". */
function CgPill({ v, onFix }: { v: any; onFix: (field: string) => void }) {
  if (!v.cargurus) return <span className="whitespace-nowrap text-xs font-semibold text-slate-400" title="Only vehicles for sale go to CarGurus">Not on CarGurus</span>;
  const iss: Issue[] = v.cargurus.issues;
  if (!iss.length)
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200" title="On CarGurus with every detail filled in">
        <i className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> CarGurus ready
      </span>
    );
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onFix(iss[0].field);
      }}
      title={'Sent to CarGurus — these details are sent empty:\n' + iss.map((x) => `• ${x.msg}`).join('\n') + '\n\nClick to complete them'}
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
    >
      <i className="h-1.5 w-1.5 rounded-full bg-amber-500" /> On CarGurus · {iss.length} detail{iss.length === 1 ? '' : 's'} missing
    </button>
  );
}

/** Sort by (the server sorts: the whole inventory, not only the page shown) */
const SORT_OPTIONS: [string, string][] = [
  ['newest', 'Newest First'],
  ['stock_asc', 'Stock Number: Low to High'],
  ['stock_desc', 'Stock Number: High to Low'],
  ['year_desc', 'Year: Newest First'],
  ['year_asc', 'Year: Oldest First'],
  ['mileage_asc', 'Mileage: Lowest First'],
  ['mileage_desc', 'Mileage: Highest First'],
  ['price_asc', 'Price: Low to High'],
  ['price_desc', 'Price: High to Low'],
];

/** "Sort by" menu: a button that opens the 9 orders as radio choices (keyboard: ↑ ↓ Home End, Enter, Esc) */
function SortMenu({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  // which edge of the button the menu opens from, so it always stays on screen (phones: left; desktop: right)
  const [alignLeft, setAlignLeft] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const current = SORT_OPTIONS.find(([k]) => k === value) || SORT_OPTIONS[0];
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent | TouchEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', out);
    document.addEventListener('touchstart', out);
    // focus the chosen option
    box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    return () => {
      document.removeEventListener('mousedown', out);
      document.removeEventListener('touchstart', out);
    };
  }, [open]);
  const pick = (k: string) => {
    onChange(k);
    setOpen(false);
    btn.current?.focus();
  };
  return (
    <div ref={box} className="relative">
      <button
        ref={btn}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          const r = btn.current?.getBoundingClientRect();
          if (r) {
            const menuW = window.innerWidth >= 768 ? 288 : Math.min(384, window.innerWidth - 32);
            setAlignLeft(r.left + menuW <= window.innerWidth - 16);
          }
          setOpen((o) => !o);
        }}
        className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 shadow-sm hover:bg-slate-50"
      >
        <ArrowUpDown className="h-4 w-4 text-slate-500" aria-hidden />
        <span className="text-slate-500">Sort:</span>
        <span className="font-semibold">{current[1]}</span>
        <ChevronDown className={cx('h-4 w-4 text-slate-500 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Sort by"
          // phones: as wide as the screen allows (max 384 px); desktop: 288 px. It opens from the button's left edge when
          // there is room on the right (the button on its own line on a phone), otherwise from its right edge.
          className={cx(
            'absolute z-30 mt-1.5 w-[calc(100vw-2rem)] max-w-sm overflow-hidden rounded-xl border border-slate-200 bg-white py-1.5 shadow-[0_16px_40px_rgba(15,23,42,0.18)] md:w-72',
            alignLeft ? 'left-0 right-auto' : 'left-auto right-0',
          )}
          onKeyDown={(e) => {
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
            const i = items.indexOf(document.activeElement as HTMLElement);
            const go = (n: number) => {
              e.preventDefault();
              items[(n + items.length) % items.length]?.focus();
            };
            if (e.key === 'ArrowDown') go(i + 1);
            else if (e.key === 'ArrowUp') go(i - 1);
            else if (e.key === 'Home') go(0);
            else if (e.key === 'End') go(items.length - 1);
            else if (e.key === 'Escape' || e.key === 'Tab') {
              setOpen(false);
              if (e.key === 'Escape') btn.current?.focus();
            }
          }}
        >
          <div className="flex items-center gap-1.5 border-b border-slate-100 px-4 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <ArrowUpDown className="h-3.5 w-3.5" aria-hidden /> Sort by
          </div>
          {SORT_OPTIONS.map(([k, label]) => {
            const on = k === value;
            return (
              <button
                key={k}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                onClick={() => pick(k)}
                className={cx(
                  'flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm outline-none transition hover:bg-slate-50 focus-visible:bg-slate-100',
                  on ? 'bg-blue-50/60 font-semibold text-blue-700' : 'text-slate-700',
                )}
              >
                <span className="whitespace-nowrap">{label}</span>
                {/* radio indicator on the right: ● chosen / ○ not */}
                <span className={cx('flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2', on ? 'border-blue-600' : 'border-slate-300')} aria-hidden>
                  {on && <span className="h-2 w-2 rounded-full bg-blue-600" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function InventoryPage() {
  const [status, setStatus] = useState('');
  const [cg, setCg] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(1);
  const toast = useToast();
  const router = useRouter();
  const { data, setData, loading, error, reload } = useApi(
    `/dealer/vehicles?status=${status}&cg=${cg}&q=${encodeURIComponent(q.trim())}&sort=${sort}&page=${page}&pageSize=50`,
  );

  const [fbVehicle, setFbVehicle] = useState<any>(null);
  const [recVehicle, setRecVehicle] = useState<any>(null);
  // delete straight from the table (asks first)
  const [delVehicle, setDelVehicle] = useState<any>(null);
  const [deleting, setDeleting] = useState(false);

  // search from the top bar of the portal: /dealer/inventory?q=…
  useEffect(() => {
    const read = () => {
      const term = new URLSearchParams(window.location.search).get('q');
      if (term !== null) {
        setQ(term);
        setPage(1);
      }
    };
    read();
    window.addEventListener('dealer-search', read);
    return () => window.removeEventListener('dealer-search', read);
  }, []);

  // changes made from the "Just tell it" bar (mark sold, prices …): show them straight away
  useEffect(() => {
    const again = () => void reload();
    window.addEventListener('inventory-changed', again);
    return () => window.removeEventListener('inventory-changed', again);
  }, [reload]);

  // photos that still need the branding bands are done in the background (progress pill at the bottom)
  useEffect(() => {
    void brandRun();
    return onBrandingChange(() => reload());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = (id: string, field?: string) => router.push(`/dealer/inventory/${id}${field ? `?focus=${encodeURIComponent(field)}` : ''}`);

  async function deleteVehicle() {
    if (!delVehicle) return;
    setDeleting(true);
    try {
      await api(`/dealer/vehicles/${delVehicle.id}`, { method: 'DELETE' });
      toast.ok(`${vehicleName(delVehicle) || 'Vehicle'} deleted`);
      setDelVehicle(null);
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  async function quick(v: any, body: Record<string, unknown>, msg: string) {
    // update the row at once, then save (like the old portal)
    setData({ ...data, items: data.items.map((x: any) => (x.id === v.id ? { ...x, ...body } : x)) });
    let ok = false;
    try {
      await api(`/dealer/vehicles/${v.id}`, { method: 'PATCH', body });
      toast.ok(msg);
      ok = true;
    } catch (e) {
      toast.error((e as Error).message);
    }
    reload();
    return ok;
  }

  const counts = data?.counts || {};
  const all = (counts.PUBLISHED || 0) + (counts.DRAFT || 0) + (counts.SOLD || 0);
  const CG = !!data?.cargurusOn;
  const filtered = !!(status || cg || q.trim());

  return (
    <>
      <PageHeader
        title="Inventory"
        desc="Published vehicles appear online, while drafts and sold vehicles remain hidden."
        actions={
          <>
            <LinkButton href="/dealer/inventory/import" variant="secondary">
              <Upload className="h-4 w-4" /> Import CSV / XML
            </LinkButton>
            <LinkButton href="/dealer/inventory/new">
              <Plus className="h-4 w-4" /> Add vehicle
            </LinkButton>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg bg-white p-1 text-xs font-semibold ring-1 ring-slate-200">
          {[
            ['', 'All', all],
            ['PUBLISHED', 'For sale', counts.PUBLISHED || 0],
            ['DRAFT', 'Drafts', counts.DRAFT || 0],
            ['SOLD', 'Sold', counts.SOLD || 0],
          ].map(([k, label, n]) => (
            <button
              key={k as string}
              onClick={() => {
                setStatus(k as string);
                setCg('');
                setPage(1);
              }}
              className={cx('rounded-md px-3 py-1.5', status === k && !cg ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-50')}
            >
              {label} <span className={status === k && !cg ? 'text-blue-200' : 'text-slate-400'}>{n}</span>
            </button>
          ))}
        </div>
        {CG && (
          <div className="flex rounded-lg bg-white p-1 text-xs font-semibold ring-1 ring-slate-200">
            {[
              ['', 'All inventory', null],
              ['ready', 'CarGurus ready', counts.cgReady || 0],
              ['bad', 'CarGurus: details missing', counts.cgExcluded || 0],
            ].map(([k, label, n]) => (
              <button
                key={k as string}
                onClick={() => {
                  setCg(k as string);
                  if (k) setStatus('');
                  setPage(1);
                }}
                className={cx('rounded-md px-3 py-1.5', cg === k ? (k === 'bad' ? 'bg-red-600 text-white' : k === 'ready' ? 'bg-emerald-600 text-white' : 'bg-blue-700 text-white') : 'text-slate-600 hover:bg-slate-50')}
              >
                {label} {n !== null && <span className={cg === k ? 'text-white/70' : 'text-slate-400'}>{n as number}</span>}
              </button>
            ))}
          </div>
        )}
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input
            type="search"
            className="pl-9"
            placeholder="Search make, model, stock number or VIN"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <SortMenu
          value={sort}
          onChange={(v) => {
            setSort(v);
            setPage(1);
          }}
        />
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {loading && !data ? (
          <Loading />
        ) : error ? (
          <div className="p-4">
            <ErrorBox error={error} retry={reload} />
          </div>
        ) : !data.items.length ? (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <Car className="mb-3 h-10 w-10 text-slate-300" />
            <b className="text-slate-900">{filtered ? 'No vehicle matches this filter' : 'Your lot is empty'}</b>
            <span className="mt-1 max-w-md text-sm text-slate-500">
              {filtered ? 'Try another search or status.' : 'Add your first vehicle with photos and a price, or import your whole inventory from a CSV, TSV or XML file.'}
            </span>
            {!filtered && (
              <div className="mt-4 flex gap-2">
                <LinkButton href="/dealer/inventory/new">
                  <Plus className="h-4 w-4" /> Add vehicle
                </LinkButton>
                <LinkButton href="/dealer/inventory/import" variant="secondary">
                  <Upload className="h-4 w-4" /> Import a file
                </LinkButton>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Vehicle</th>
                  <th className="px-4 py-3">Stock #</th>
                  <th className="px-4 py-3 text-right">Price</th>
                  <th className="px-4 py-3 text-right">Mileage</th>
                  <th className="px-4 py-3">Website</th>
                  {CG && <th className="px-4 py-3">CarGurus</th>}
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((v: any) => {
                  const [stLabel, stCls] = WEBSITE[v.status] || WEBSITE.DRAFT;
                  return (
                    <tr key={v.id} className="cursor-pointer hover:bg-slate-50" onClick={() => open(v.id)}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="flex h-11 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100">
                            {v.images[0] ? <img src={mediaUrl(v.images[0])} alt="" loading="lazy" className="h-full w-full object-cover" /> : <ImageIcon className="h-4 w-4 text-slate-400" />}
                          </div>
                          <div className="min-w-0">
                            <b className="block truncate text-slate-900">{vehicleName(v)}</b>
                            {/* phones: Stock # first (the Stock # column is hidden there) · desktop: unchanged */}
                            <div className="text-xs text-slate-500 md:hidden">
                              {[String(v.stockNumber || '').trim() && `Stock #${String(v.stockNumber).trim()}`, v.bodyStyle, v.exteriorColor].filter(Boolean).join(' · ')}
                              {[String(v.stockNumber || '').trim(), v.bodyStyle, v.exteriorColor].some(Boolean) && ' · '}
                              {v.images.length ? `${v.images.length} photo${v.images.length === 1 ? '' : 's'}` : <span className="font-semibold text-amber-600">no photos</span>}
                            </div>
                            <div className="hidden text-xs text-slate-500 md:block">
                              {[v.bodyStyle, v.exteriorColor].filter(Boolean).join(' · ') || '—'} ·{' '}
                              {v.images.length ? `${v.images.length} photo${v.images.length === 1 ? '' : 's'}` : <span className="font-semibold text-amber-600">no photos</span>}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">{v.stockNumber || '—'}</td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-900">{money(v.price)}</td>
                      <td className="px-4 py-3 text-right">{(Number(v.mileage) || 0).toLocaleString('en-US')} mi</td>
                      <td className="px-4 py-3">
                        <span className={cx('rounded-full px-2.5 py-1 text-xs font-bold ring-1', stCls)}>{stLabel}</span>
                      </td>
                      {CG && (
                        <td className="px-4 py-3">
                          <CgPill v={v} onFix={(f) => open(v.id, f)} />
                        </td>
                      )}
                      <td className="whitespace-nowrap px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          title={v.featured ? 'Featured on your home page' : 'Feature on your home page'}
                          onClick={() => quick(v, { featured: !v.featured }, v.featured ? 'Removed from featured' : 'Featured on your home page')}
                          className="mr-1 rounded-md p-1.5 hover:bg-slate-100"
                        >
                          <Star className={cx('h-4 w-4', v.featured ? 'fill-amber-400 text-amber-400' : 'text-slate-300')} />
                        </button>
                        {v.status === 'PUBLISHED' && (
                          <button
                            type="button"
                            title="Recommend to dealer"
                            aria-label={`Recommend ${vehicleName(v)} to another dealer`}
                            onClick={() => setRecVehicle(v)}
                            className="mr-1 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-blue-700"
                          >
                            <Handshake className="h-4 w-4" />
                          </button>
                        )}
                        <Button
                          size="sm"
                          className="mr-1 inline-flex items-center gap-1 border-transparent bg-[#1877F2] text-xs font-bold text-white hover:bg-[#166fe5]"
                          onClick={() => setFbVehicle(v)}
                          title={mpMissing(v).length === 0 ? 'Post to Facebook · Marketplace ready' : 'Post to Facebook'}
                        >
                          <FacebookIcon className="h-3.5 w-3.5" /> FB
                          {mpMissing(v).length === 0 && <span className="ml-0.5 rounded bg-white/25 px-1 text-[10px] font-extrabold" title="Marketplace ready">MP</span>}
                        </Button>
                        {v.status === 'PUBLISHED' ? (
                          <Button size="sm" variant="secondary" onClick={() => quick(v, { status: 'SOLD' }, 'Marked as sold - hidden from your website')}>
                            Mark sold
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              if (!v.images.length) {
                                toast.error('Add at least one photo before publishing.');
                                open(v.id, 'images');
                                return;
                              }
                              // published → offer to post it on Facebook right away
                              void quick(v, { status: 'PUBLISHED' }, 'Published - live on your website').then((ok) => ok && setFbVehicle({ ...v, status: 'PUBLISHED' }));
                            }}
                          >
                            Publish
                          </Button>
                        )}{' '}
                        {v.status !== 'SOLD' && (
                          <Link
                            href={`/dealer/deals/new?vehicleId=${v.id}`}
                            title="Sell car / Bill of Sale"
                            className="mr-1 inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                          >
                            <FileSignature className="h-3.5 w-3.5" /> Sell
                          </Link>
                        )}
                        <Link href={`/dealer/inventory/${v.id}`} className="inline-flex rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                          Edit
                        </Link>
                        <button
                          type="button"
                          title="Delete this vehicle"
                          aria-label={`Delete ${vehicleName(v)}`}
                          onClick={() => setDelVehicle(v)}
                          className="ml-1 inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:border-red-300 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </div>
        )}
      </div>

      <FbPostModal vehicle={fbVehicle} onClose={() => setFbVehicle(null)} />
      <RecommendModal open={!!recVehicle} vehicle={recVehicle && toRecommend(recVehicle)} onClose={() => setRecVehicle(null)} />
      <Modal
        open={!!delVehicle}
        onClose={() => !deleting && setDelVehicle(null)}
        title={`Delete ${delVehicle ? vehicleName(delVehicle) || 'this vehicle' : 'this vehicle'}?`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDelVehicle(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={deleteVehicle}>
              <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Delete vehicle
            </Button>
          </>
        }
      >
        {delVehicle && (
          <p>
            {delVehicle.stockNumber ? <>Stock #{delVehicle.stockNumber} · </> : null}
            {money(delVehicle.price)} — it disappears from your website, your feeds and CarGurus. This cannot be undone.
            {delVehicle.status === 'PUBLISHED' && <span className="mt-2 block text-xs text-slate-500">Sold it? Use “Mark sold” instead to keep it in your records.</span>}
          </p>
        )}
      </Modal>
    </>
  );
}
