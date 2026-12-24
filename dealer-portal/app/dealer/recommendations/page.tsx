'use client';

import { useEffect, useState } from 'react';
import { ExternalLink, Handshake, ImageIcon, Mail, Phone, ThumbsDown, ThumbsUp } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from '@/components/toast';
import { useTenant } from '@/components/DealerShell';
import { distanceText, placeText, RecommendModal } from '@/components/RecommendModal';
import { NetworkSearch, Photo } from '@/components/NetworkSearch';
import { dateTime, money } from '@/lib/format';
import { Badge, Button, Empty, ErrorBox, Loading, PageHeader, Pagination, Tabs, cx } from '@/components/ui';

type Status = 'PENDING' | 'VIEWED' | 'INTERESTED' | 'DECLINED';
type Tab = 'received' | 'sent';
interface Rec {
  id: string;
  status: Status;
  message: string;
  createdAt: string;
  viewedAt: string | null;
  dealer: { id: string; name: string; logo: string; phone: string; email: string; city: string; state: string; miles: number | null };
  /** mine: the vehicle belongs to this dealership */
  vehicle: { mine: boolean; title: string; state: 'for_sale' | 'sold' | 'unavailable'; price: unknown; mileage: number | null; stockNumber: string; thumbnail: string; url: string };
}
type List = { items: Rec[]; total: number; page: number; pageSize: number };

const LABEL: Record<Tab, Record<Status, [string, string]>> = {
  received: { PENDING: ['New', 'blue'], VIEWED: ['Viewed', 'slate'], INTERESTED: ['Interested', 'green'], DECLINED: ['Declined', 'red'] },
  sent: { PENDING: ['Pending', 'amber'], VIEWED: ['Viewed', 'blue'], INTERESTED: ['Interested', 'green'], DECLINED: ['Declined', 'red'] },
};

/** Recommendations: vehicles other dealerships recommended to this one, and the ones it recommended. */
export default function RecommendationsPage() {
  // ?tab=sent · ?id=<recommendation> (the link in the e-mail)
  const [start, setStart] = useState<{ tab: Tab; id: string } | null>(null);
  const [tab, setTab] = useState<Tab>('received');
  const [adding, setAdding] = useState(false);
  const [rev, setRev] = useState(0);
  const [term, setTerm] = useState(''); // search results take the place of the lists
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const t: Tab = p.get('tab') === 'sent' ? 'sent' : 'received';
    setTab(t);
    setStart({ tab: t, id: p.get('id') || '' });
  }, []);
  const open = (t: Tab) => {
    setTerm('');
    setTab(t);
    setStart({ tab: t, id: '' });
    window.history.replaceState(null, '', t === 'sent' ? '?tab=sent' : window.location.pathname);
  };
  const sent = () => {
    open('sent');
    setRev((n) => n + 1);
  };
  if (!start) return <Loading />;
  return (
    <>
      <PageHeader
        title="Recommendations"
        desc="Vehicles that dealerships on the platform recommend to each other."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Handshake className="h-4 w-4" /> Recommend my vehicle
          </Button>
        }
      />
      {/* a new key after sending empties the search box */}
      <NetworkSearch key={`search-${rev}`} term={term} onTerm={setTerm} onSent={sent} />
      {!term && (
        <>
          <Tabs
            tabs={[
              { id: 'received', label: 'Received' },
              { id: 'sent', label: 'Sent' },
            ]}
            value={tab}
            onChange={(t) => open(t as Tab)}
          />
          <RecList key={`${tab}-${rev}`} tab={tab} focus={start.id} onAdd={() => setAdding(true)} />
        </>
      )}
      <RecommendModal
        open={adding}
        onClose={() => setAdding(false)}
        onSent={sent}
      />
    </>
  );
}

function RecList({ tab, focus, onAdd }: { tab: Tab; focus: string; onAdd: () => void }) {
  const toast = useToast();
  const { support } = useTenant();
  const [page, setPage] = useState(0);
  const { data, setData, error, reload } = useApi<List>(`/dealer/recommendations/${tab}?pageSize=20${page ? `&page=${page}` : focus ? `&id=${encodeURIComponent(focus)}` : ''}`);
  const [busy, setBusy] = useState('');

  // opened = viewed. The rows keep their "New" badge until the page is opened again.
  const fresh = tab === 'received' && !support ? (data?.items || []).filter((r) => r.status === 'PENDING').map((r) => r.id).join() : '';
  useEffect(() => {
    if (!fresh) return;
    void Promise.allSettled(fresh.split(',').map((id) => api(`/dealer/recommendations/${id}/status`, { method: 'PATCH', body: { status: 'VIEWED' } }))).then(() => window.dispatchEvent(new Event('recommendations-changed')));
  }, [fresh]);

  const loaded = !!data;
  useEffect(() => {
    if (loaded && focus) document.getElementById(`rec-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [loaded, focus]);

  const answer = async (r: Rec, status: Status) => {
    setBusy(r.id + status);
    try {
      const next = await api<Rec>(`/dealer/recommendations/${r.id}/status`, { method: 'PATCH', body: { status } });
      setData((d) => d && { ...d, items: d.items.map((x) => (x.id === r.id ? next : x)) });
      toast.ok(status === 'INTERESTED' ? `Marked as interested. ${r.dealer.name} sees your answer.` : 'Declined');
      window.dispatchEvent(new Event('recommendations-changed'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  if (error && !data) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <Loading />;
  if (!data.items.length)
    return (
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <Empty
          icon={<Handshake className="h-6 w-6" />}
          title={tab === 'received' ? 'No recommendations yet' : 'You have not recommended a vehicle yet'}
          desc={tab === 'received' ? 'When another dealership recommends a vehicle to you, it shows up here and you get an email.' : 'Find a vehicle at another dealership above, or send one of yours.'}
          action={
            tab === 'sent' ? (
              <Button size="sm" onClick={onAdd}>
                Recommend my vehicle
              </Button>
            ) : undefined
          }
        />
      </div>
    );

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <ul className="divide-y divide-slate-100">
        {data.items.map((r) => {
          const v = r.vehicle;
          const [label, color] = LABEL[tab][r.status];
          const place = [placeText(r.dealer), distanceText(r.dealer.miles)].filter(Boolean).join(', ');
          return (
            <li key={r.id} id={`rec-${r.id}`} className={cx('flex flex-col gap-4 p-4 sm:flex-row sm:p-5', focus === r.id && 'bg-blue-50/60')}>
              <div className="flex aspect-[4/3] w-full shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 sm:w-44 sm:self-start">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {v.thumbnail.startsWith('/dealer/') ? <Photo src={v.thumbnail} /> : v.thumbnail ? <img src={mediaUrl(v.thumbnail)} alt="" loading="lazy" className="h-full w-full object-cover" /> : <ImageIcon className="h-6 w-6 text-slate-400" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {r.dealer.logo && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={mediaUrl(r.dealer.logo)} alt="" className="h-6 w-6 rounded border border-slate-200 bg-white object-contain" />
                  )}
                  <span className="text-slate-600">
                    {tab === 'received' ? 'Recommended by' : 'Recommended to'} <b className="text-slate-900">{r.dealer.name || (placeText(r.dealer) ? 'a dealership' : 'another dealership')}</b>
                    {place && (placeText(r.dealer) ? ` in ${place}` : `, ${place}`)}
                  </span>
                  <Badge color={color}>{label}</Badge>
                  {tab === 'received' && v.mine && <Badge>Your vehicle</Badge>}
                </div>
                <h2 className="mt-1.5 break-words text-base font-bold text-slate-900">
                  {v.url ? (
                    <a href={v.url} target="_blank" rel="noreferrer" className="hover:text-blue-700 hover:underline">
                      {v.title} <ExternalLink className="inline h-3.5 w-3.5 align-[-1px] text-slate-400" aria-label="(opens the vehicle page)" />
                    </a>
                  ) : (
                    v.title
                  )}
                </h2>
                {v.state === 'unavailable' ? (
                  <p className="text-sm text-slate-500">{tab === 'sent' && v.mine ? 'Not for sale on your website any more.' : 'No longer available.'}</p>
                ) : (
                  <p className="flex flex-wrap items-center gap-x-2 text-sm text-slate-600">
                    <b className="text-slate-900">{Number(v.price) > 0 ? money(v.price) : 'Contact for price'}</b>
                    {v.mileage ? <span>{v.mileage.toLocaleString('en-US')} mi</span> : null}
                    {v.stockNumber && <span>Stock #{v.stockNumber}</span>}
                    {v.state === 'sold' && <Badge color="violet">Sold</Badge>}
                  </p>
                )}
                {r.message && <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{r.message}</p>}
                <p className="mt-2 text-xs text-slate-500">
                  {dateTime(r.createdAt)}
                  {tab === 'sent' && r.viewedAt && `. Viewed ${dateTime(r.viewedAt)}`}
                </p>
                {(r.dealer.phone || r.dealer.email) && (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-blue-700">
                    {r.dealer.phone && (
                      <a href={`tel:${r.dealer.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1.5 hover:underline">
                        <Phone className="h-3.5 w-3.5" /> {r.dealer.phone}
                      </a>
                    )}
                    {r.dealer.email && (
                      <a href={`mailto:${r.dealer.email}?subject=${encodeURIComponent(v.title)}`} className="inline-flex items-center gap-1.5 break-all hover:underline">
                        <Mail className="h-3.5 w-3.5 shrink-0" /> {r.dealer.email}
                      </a>
                    )}
                  </div>
                )}
              </div>
              {tab === 'received' && (
                <div className="flex shrink-0 gap-2 sm:w-40 sm:flex-col">
                  {r.status !== 'INTERESTED' && v.state === 'for_sale' && (
                    <Button size="sm" loading={busy === `${r.id}INTERESTED`} disabled={!!busy} onClick={() => answer(r, 'INTERESTED')}>
                      <ThumbsUp className="h-3.5 w-3.5" /> Mark interested
                    </Button>
                  )}
                  {r.status !== 'DECLINED' && (
                    <Button size="sm" variant="secondary" loading={busy === `${r.id}DECLINED`} disabled={!!busy} onClick={() => answer(r, 'DECLINED')}>
                      <ThumbsDown className="h-3.5 w-3.5" /> Decline
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
    </div>
  );
}
