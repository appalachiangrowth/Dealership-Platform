'use client';

import { useState } from 'react';
import { ExternalLink, Flag, Monitor, RefreshCw, Trash2 } from 'lucide-react';
import { mediaUrl } from '@/lib/api';
import { fb, useFb } from '@/lib/facebook';
import { useApi } from '@/lib/useApi';
import { Badge, Button, Drawer, Empty, ErrorBox, Input, Loading } from '@/components/ui';
import { useToast } from '@/components/toast';
import { safeHttps } from '@/components/fb/FbSafety';

const DAYS = 4;

type RefreshPost = {
  id: string; vehicleId: string; title: string; stock: string; vin: string; photo: string; price: number | null; url: string; fbPostId: string;
  postedAt: string; lastCheckedAt: string | null; ageDays: number; status: 'ACTIVE' | 'REPORTED'; reportedAt: string | null; reportReason: string | null;
  mine: boolean; isRefreshDue: boolean;
};
type RefreshData = { days: number; count: number; items: RefreshPost[] };
type DeleteResult = { facebook: { queued: boolean; reason: string } };

const day = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** "Refresh (3)": posts that have been on Marketplace for 4+ days, each with Delete and Report */
export function FbRefresh({ onChanged }: { onChanged: () => unknown }) {
  const toast = useToast();
  const { setViewOpen } = useFb();
  const { data, loading, error, reload } = useApi<RefreshData>(`/dealer/facebook/listings/refresh-candidates?days=${DAYS}`);
  const [open, setOpen] = useState(false);
  /** "delete:<id>" / "report:<id>" while that request runs */
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  /** the post whose reason box is open */
  const [reporting, setReporting] = useState('');
  const [reason, setReason] = useState('');
  /** what the dealer still has to do on Facebook after a delete */
  const [notice, setNotice] = useState<{ text: string; browser: boolean } | null>(null);

  const count = data?.count ?? 0;
  if (!count && !open && !error) return null;

  const run = async (kind: 'delete' | 'report', p: RefreshPost, fn: () => Promise<void>) => {
    setBusy(`${kind}:${p.id}`);
    setFailed(null);
    try {
      await fn();
      await reload();
      void onChanged();
    } catch (e) {
      setFailed({ id: p.id, text: (e as Error).message });
    } finally {
      setBusy('');
    }
  };

  const remove = (p: RefreshPost) =>
    run('delete', p, async () => {
      const r = await fb.del<DeleteResult>(`listings/${p.id}`);
      setNotice(
        r.facebook.queued
          ? { text: `${p.title}: removed from this list. To take it off Facebook, open the browser when its turn comes and confirm Delete there.`, browser: true }
          : { text: `${p.title}: removed from this list, but it is still on Facebook. It could not be queued: ${r.facebook.reason}. Delete it on Facebook, then choose "Mark removed" for the car.`, browser: false },
      );
    });

  const report = (p: RefreshPost) =>
    run('report', p, async () => {
      await fb.post(`listings/${p.id}/report`, { reason: reason.trim() || undefined });
      setReporting('');
      setReason('');
      toast.ok('Post reported.');
    });

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          setOpen(true);
          void reload();
        }}
        title={`Posts that are ${DAYS} or more days old`}
      >
        <RefreshCw className="h-3.5 w-3.5" /> Refresh
        {count > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[11px] font-bold leading-4 text-white">{count}</span>}
      </Button>

      <Drawer
        open={open}
        onClose={() => {
          setOpen(false);
          setNotice(null);
          setFailed(null);
          setReporting('');
        }}
        title={`Posts to refresh${count ? ` (${count})` : ''}`}
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-500">Marketplace posts that were posted or last checked {DAYS} or more days ago, oldest first.</p>

          {notice && (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <span className="min-w-0 flex-1">{notice.text}</span>
              {notice.browser && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setOpen(false);
                    setNotice(null);
                    setViewOpen(true);
                  }}
                >
                  <Monitor className="h-3.5 w-3.5" /> Show browser
                </Button>
              )}
            </div>
          )}

          {error && <ErrorBox error={error} retry={reload} />}
          {loading && !data ? (
            <Loading />
          ) : !data ? null : !data.items.length ? (
            <Empty title={`No posts older than ${DAYS} days need refreshing`} icon={<RefreshCw className="h-6 w-6" />} />
          ) : (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {data.items.map((p) => (
                <li key={p.id} className="p-4">
                  <div className="flex gap-3">
                    {p.photo ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={mediaUrl(p.photo)} alt="" className="h-14 w-20 shrink-0 rounded-md object-cover" />
                    ) : (
                      <div className="flex h-14 w-20 shrink-0 items-center justify-center rounded-md bg-slate-100 text-[10px] text-slate-400">no photo</div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">{p.title || 'Untitled vehicle'}</span>
                        <Badge color={p.status === 'REPORTED' ? 'red' : 'green'}>{p.status}</Badge>
                        <Badge color="amber">{p.ageDays} days</Badge>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {[p.price !== null && `$${p.price.toLocaleString('en-US')}`, p.stock && `#${p.stock}`, `posted ${day(p.postedAt)}`, p.lastCheckedAt && `checked ${day(p.lastCheckedAt)}`]
                          .filter(Boolean)
                          .join(' · ')}
                        {!!safeHttps(p.url) && (
                          <a href={safeHttps(p.url)} target="_blank" rel="noopener noreferrer" className="ml-2 inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline">
                            View <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      {p.status === 'REPORTED' && p.reportReason && <div className="mt-1 break-words text-xs text-red-700">Reported: {p.reportReason}</div>}
                      {!p.mine && <div className="mt-1 text-xs text-slate-500">Posted with another team member&apos;s Facebook login.</div>}

                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button size="sm" variant="danger" disabled={!!busy} loading={busy === `delete:${p.id}`} onClick={() => remove(p)}>
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!!busy}
                          aria-expanded={reporting === p.id}
                          onClick={() => {
                            setReporting(reporting === p.id ? '' : p.id);
                            setReason('');
                          }}
                        >
                          <Flag className="h-3.5 w-3.5" /> Report
                        </Button>
                      </div>

                      {reporting === p.id && (
                        <form
                          className="mt-3 flex flex-wrap items-center gap-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void report(p);
                          }}
                        >
                          <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Reason (optional)" aria-label="Reason (optional)" className="min-w-[160px] flex-1" />
                          <Button type="submit" size="sm" disabled={!!busy} loading={busy === `report:${p.id}`}>
                            Send report
                          </Button>
                          <span className="w-full text-xs text-slate-500">Saved for your team only. Nothing is sent to Facebook and the post stays up.</span>
                        </form>
                      )}
                      {failed?.id === p.id && (
                        <div role="alert" className="mt-2 text-xs text-red-600">
                          {failed.text}
                        </div>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Drawer>
    </>
  );
}
