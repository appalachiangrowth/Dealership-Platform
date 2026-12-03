'use client';

/**
 * Support messages from dealerships (dealer portal › Contact Us), e.g. "Request to Enable CarGurus Feed Integration".
 * Used by Platform Admin › Support messages (all dealerships) and on a dealership's page (dealerId).
 * Every change fires "pa:support-messages" so the sidebar badge updates at once.
 */
import Link from 'next/link';
import { useState } from 'react';
import { CheckCircle2, Mail, MailOpen, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from './toast';
import { Badge, Button, Empty, ErrorBox, Loading, Pagination, cx } from './ui';
import { ago, dateTime } from '@/lib/format';

export type SupportMessage = {
  id: string;
  dealerId: string;
  dealershipName: string;
  dealerCode: string;
  topic: string;
  subject: string;
  body: string;
  senderLogin: string;
  senderName: string;
  senderEmail: string;
  isRead: boolean;
  readAt: string | null;
  readBy: string;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedBy: string;
  createdAt: string;
};
type ListResponse = { items: SupportMessage[]; total: number; page: number; pageSize: number; counts: { unread: number; open: number; resolved: number; all: number } };

const TOPIC_LABEL: Record<string, string> = { cargurus: 'CarGurus' };
const STATUSES = [
  ['unread', 'Unread'],
  ['open', 'Open'],
  ['resolved', 'Resolved'],
  ['all', 'All'],
] as const;

export const notifySupportMessages = () => window.dispatchEvent(new Event('pa:support-messages'));

export function SupportMessages({ dealerId, q = '', initialStatus = 'open', showDealer = true }: { dealerId?: string; q?: string; initialStatus?: string; showDealer?: boolean }) {
  const toast = useToast();
  const [status, setStatus] = useState(initialStatus);
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ status, page: String(page), pageSize: '20' });
  if (dealerId) qs.set('dealerId', dealerId);
  if (q) qs.set('q', q);
  const { data, setData, loading, error, reload } = useApi<ListResponse>(`/platform/support-messages?${qs.toString()}`);
  const [busy, setBusy] = useState('');

  const patch = async (m: SupportMessage, body: { isRead?: boolean; resolved?: boolean }, done: string) => {
    setBusy(m.id);
    try {
      const next = await api<SupportMessage>(`/platform/support-messages/${m.id}`, { method: 'PATCH', body });
      // update in place (the row stays until the next reload, so it does not jump away under the cursor)
      setData((d) => (d ? { ...d, items: d.items.map((x) => (x.id === m.id ? next : x)) } : d));
      toast.ok(done);
      notifySupportMessages();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const readAll = async () => {
    setBusy('all');
    try {
      const r = await api<{ updated: number }>(`/platform/support-messages/read-all${dealerId ? `?dealerId=${encodeURIComponent(dealerId)}` : ''}`, { method: 'POST' });
      toast.ok(r.updated ? `${r.updated} marked as read` : 'Nothing unread');
      notifySupportMessages();
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const c = data?.counts;
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div className="flex flex-wrap gap-1.5">
          {STATUSES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setStatus(id);
                setPage(1);
              }}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition',
                status === id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
              )}
            >
              {label}
              {c && (
                <span className={cx('rounded-full px-1.5 text-[10px]', id === 'unread' && c.unread ? 'bg-red-600 text-white' : status === id ? 'bg-white/20' : 'bg-white text-slate-500')}>
                  {c[id]}
                </span>
              )}
            </button>
          ))}
        </div>
        <Button size="sm" variant="secondary" loading={busy === 'all'} disabled={!c?.unread} onClick={readAll}>
          <MailOpen className="h-3.5 w-3.5" /> Mark all read
        </Button>
      </div>

      {loading && !data ? (
        <Loading />
      ) : error ? (
        <div className="p-4">
          <ErrorBox error={error} retry={reload} />
        </div>
      ) : !data?.items.length ? (
        <Empty title={status === 'unread' ? 'No unread messages' : 'No messages'} desc="Messages dealerships send from Contact Us in their portal appear here." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.items.map((m) => (
            <li key={m.id} className={cx('flex flex-col gap-2 px-4 py-4 sm:px-5', !m.isRead && 'bg-blue-50/50')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!m.isRead && <span className="h-2 w-2 shrink-0 rounded-full bg-blue-600" aria-label="Unread" />}
                    <span className={cx('text-sm text-slate-900', !m.isRead ? 'font-bold' : 'font-semibold')}>{m.subject}</span>
                    {m.topic && <Badge color="violet">{TOPIC_LABEL[m.topic] || m.topic}</Badge>}
                    {m.resolved ? <Badge color="green">Resolved</Badge> : !m.isRead ? <Badge color="blue">New</Badge> : null}
                  </div>
                  <div className="text-xs text-slate-500">
                    {showDealer && (
                      <>
                        <Link href={`/platform/dealers/${m.dealerId}`} className="font-semibold text-slate-700 hover:underline">
                          {m.dealershipName}
                        </Link>
                        {m.dealerCode && <span className="font-mono"> · {m.dealerCode}</span>}
                        {' · '}
                      </>
                    )}
                    from {m.senderName || m.senderLogin || 'dealer'}
                    {m.senderEmail && (
                      <>
                        {' · '}
                        <a href={`mailto:${m.senderEmail}?subject=${encodeURIComponent(`Re: ${m.subject}`)}`} className="text-blue-700 hover:underline">
                          {m.senderEmail}
                        </a>
                      </>
                    )}
                    {' · '}
                    <span title={dateTime(m.createdAt)}>{ago(m.createdAt)}</span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  <Button size="sm" variant="ghost" disabled={busy === m.id} onClick={() => patch(m, { isRead: !m.isRead }, m.isRead ? 'Marked as unread' : 'Marked as read')}>
                    {m.isRead ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />} {m.isRead ? 'Mark unread' : 'Mark read'}
                  </Button>
                  {m.resolved ? (
                    <Button size="sm" variant="secondary" loading={busy === m.id} onClick={() => patch(m, { resolved: false }, 'Reopened')}>
                      <RotateCcw className="h-3.5 w-3.5" /> Reopen
                    </Button>
                  ) : (
                    <Button size="sm" variant="success" loading={busy === m.id} onClick={() => patch(m, { resolved: true }, 'Marked as resolved')}>
                      <CheckCircle2 className="h-3.5 w-3.5" /> Resolve
                    </Button>
                  )}
                </div>
              </div>
              <p className="m-0 whitespace-pre-line rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-700">{m.body}</p>
              {m.resolved && m.resolvedAt && (
                <span className="text-[11px] text-slate-400">
                  Resolved {dateTime(m.resolvedAt)}
                  {m.resolvedBy && ` by ${m.resolvedBy}`}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </div>
  );
}
