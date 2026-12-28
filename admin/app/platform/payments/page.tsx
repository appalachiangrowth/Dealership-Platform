'use client';

/**
 * Platform Admin › Payments — every payment record in one list (backend /platform/payments): designs bought online,
 * designs paid outside the website, and the quotes of Design & SEO requests. Read-only: payments are still approved in
 * "Themes & releases" and "Design & SEO requests".
 */
import Link from 'next/link';
import { useState } from 'react';
import { CheckCircle2, Clock, Copy, DollarSign, Search, XCircle } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Badge, Button, Card, Drawer, Empty, ErrorBox, Input, Loading, PageHeader, Pagination, Select, StatusBadge, Table, Td } from '@/components/ui';
import { Kpi, PeriodPicker } from '@/components/VisitorBits';
import { dateTime, num, titleCase } from '@/lib/format';
import { periodDates, periodQuery, type Period } from '@/lib/visitors';

type Status = 'PAID' | 'PENDING' | 'FAILED' | 'EXPIRED';
type Category = 'THEME' | 'PAGE' | 'CUSTOM_THEME' | 'QUOTE';
type Payment = {
  source: 'purchase' | 'request' | 'quote';
  id: string;
  category: Category;
  tenantId: string;
  tenantName: string | null;
  item: string;
  method: string;
  amountCents: number;
  currency: string;
  billing: 'ONE_TIME' | 'MONTHLY' | 'YEARLY';
  status: Status;
  test: boolean;
  note: string;
  expiresAt: string | null;
  date: string;
  ref: string;
};
/** which of these a payment has depends on where it comes from */
type PaymentDetail = Payment & {
  startedBy: string;
  createdAt: string;
  reviewedBy: string;
  adminNote: string;
  dealerNote?: string;
  reference?: string;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  externalOrderId?: string | null;
  externalPaymentId?: string | null;
  hasProof?: boolean;
  requestTitle?: string;
  requestStatus?: string;
  planLabel?: string;
  createdBy?: string;
  sentAt?: string | null;
  reportedAt?: string | null;
  paidAt?: string | null;
  reviewedAt?: string | null;
  updatedAt?: string;
  unlockedAt?: string | null;
  events?: { id: string; type: string; processedAt: string }[];
};
type Sum = { currency: string; amountCents: number };
type Totals = { revenue: Sum[]; awaiting: Sum[]; paid: number; pending: number; failed: number; expired: number };
type PaymentList = {
  items: Payment[];
  total: number;
  page: number;
  pageSize: number;
  summary: { live: Totals; test: Totals };
  range: { from: string; to: string } | null;
  timeZone: string;
  dealerships: { id: string; name: string }[];
};

const CATEGORY: Record<Category, { label: string; filter: string; color: string }> = {
  THEME: { label: 'Theme', filter: 'Themes', color: 'violet' },
  PAGE: { label: 'Page', filter: 'Pages', color: 'blue' },
  CUSTOM_THEME: { label: 'Custom Theme', filter: 'Custom Themes', color: 'green' },
  QUOTE: { label: 'Design & SEO Quote', filter: 'Quotes', color: 'amber' },
};
const METHOD: Record<string, string> = { stripe: 'Stripe', paypal: 'PayPal', square: 'Square', zelle: 'Zelle', manual: 'Manual' };
const UNPAID = 'FAILED,EXPIRED';
const ALL_TIME: Period = { range: 'all', from: '', to: '' };

const methodName = (p: Payment) => METHOD[p.method] || p.method;
const usd = (cents: number, currency: string) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency });
const amount = (p: Payment) => `${usd(p.amountCents, p.currency)} ${p.currency}`;
const sums = (list: Sum[]) => list.map((s) => usd(s.amountCents, s.currency)).join(' + ') || usd(0, 'USD');
const per = (p: Payment) => (p.billing === 'MONTHLY' ? 'per month' : p.billing === 'YEARLY' ? 'per year' : '');
const short = (s: string) => (s.length > 22 ? `${s.slice(0, 12)}…${s.slice(-6)}` : s);
/** the payment page has closed, but no "paid" or "expired" message arrived from the payment company */
const overdue = (p: Payment) => p.status === 'PENDING' && !!p.expiresAt && new Date(p.expiresAt).getTime() < Date.now();

function PaymentStatus({ status }: { status: Status }) {
  return status === 'FAILED' ? <Badge color="red">Failed</Badge> : <StatusBadge status={status} />;
}

function CopyId({ value, full }: { value: string; full?: boolean }) {
  const toast = useToast();
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <span className={full ? 'break-all font-mono text-xs' : 'whitespace-nowrap font-mono text-xs'} title={value}>
        {full ? value : short(value)}
      </span>
      <button
        type="button"
        aria-label={`Copy ${value}`}
        title="Copy"
        className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        onClick={(e) => {
          e.stopPropagation();
          navigator.clipboard.writeText(value).then(
            () => toast.ok('Copied'),
            () => toast.error('Could not copy. Select the text instead.'),
          );
        }}
      >
        <Copy className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}

function DealerName({ p }: { p: Payment }) {
  const { canPlatform } = useSession();
  if (!p.tenantName) return <span>{p.tenantId} <span className="text-xs text-slate-400">(deleted)</span></span>;
  if (!canPlatform('tenants_manage')) return <b>{p.tenantName}</b>;
  return (
    <Link className="font-bold text-slate-900 hover:text-blue-700 hover:underline" href={`/platform/dealers/${encodeURIComponent(p.tenantId)}`} onClick={(e) => e.stopPropagation()}>
      {p.tenantName}
    </Link>
  );
}

/** the cards of Visitor Intelligence; a click filters the list by that status, a second click clears it */
function Summary({ data, status, onStatus }: { data: PaymentList; status: string; onStatus: (s: string) => void }) {
  const { live, test } = data.summary;
  const plus = (n: number) => (n ? ` · + ${num(n)} test` : '');
  const pick = (s: string) => () => onStatus(status === s ? '' : s);
  const period = data.range ? periodDates(data.range) : 'All time';
  return (
    <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi label="Total revenue (paid)" value={sums(live.revenue)} sub={test.paid ? `${period} · test payments not counted (${sums(test.revenue)})` : period} icon={<DollarSign className="h-4 w-4" />} accent="emerald" onClick={pick('PAID')} hint="Show paid" />
      <Kpi label="Paid transactions" value={num(live.paid)} sub={`${period}${plus(test.paid)}`} icon={<CheckCircle2 className="h-4 w-4" />} accent="blue" onClick={pick('PAID')} hint="Show paid" active={status === 'PAID'} />
      <Kpi label="Pending / awaiting payment" value={num(live.pending)} sub={`${sums(live.awaiting)} not received yet${plus(test.pending)}`} icon={<Clock className="h-4 w-4" />} accent="amber" onClick={pick('PENDING')} hint="Show pending" active={status === 'PENDING'} />
      <Kpi label="Failed / expired" value={num(live.failed + live.expired)} sub={`${num(live.failed)} failed · ${num(live.expired)} expired${plus(test.failed + test.expired)}`} icon={<XCircle className="h-4 w-4" />} accent="rose" onClick={pick(UNPAID)} hint="Show failed and expired" active={status === UNPAID} />
    </div>
  );
}

export default function PaymentsPage() {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [period, setPeriod] = useState<Period>(ALL_TIME);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Payment | null>(null);
  const query = new URLSearchParams({ q: term, tenantId, type, status, page: String(page) });
  const { data, loading, error, reload } = useApi<PaymentList>(`/platform/payments?${query}&${periodQuery(period)}`);
  const filtered = !!(q || term || tenantId || type || status || period.range !== 'all');
  /** every filter starts again at page 1 */
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };
  const clear = () => {
    setQ('');
    setTerm('');
    setTenantId('');
    setType('');
    setStatus('');
    setPeriod(ALL_TIME);
    setPage(1);
  };

  return (
    <div className="pt-1">
      <PageHeader
        title="Payments"
        desc={
          <>
            Every payment for themes, pages, custom themes and SEO, in one place.
            {data && <span className="ml-1 text-slate-400">Days run 12:00 AM – 12:00 AM ({data.timeZone.replace(/_/g, ' ')}).</span>}
          </>
        }
        actions={
          <>
            <Select value={tenantId} onChange={(e) => change(setTenantId)(e.target.value)} className="w-52!" aria-label="Dealership">
              <option value="">All dealerships</option>
              {data?.dealerships.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
            <div className="max-w-full overflow-x-auto">
              <PeriodPicker value={period} onChange={change(setPeriod)} allTime />
            </div>
          </>
        }
      />
      {data && <Summary data={data} status={status} onStatus={change(setStatus)} />}
      <Card pad={false}>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
          <form className="relative min-w-[220px] flex-1" onSubmit={(e) => { e.preventDefault(); change(setTerm)(q.trim()); }}>
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input className="pl-9" aria-label="Search payments" placeholder="Dealership, item or transaction ID, then Enter…" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
          <Select aria-label="Type" value={type} onChange={(e) => change(setType)(e.target.value)} className="w-40!">
            <option value="">All types</option>
            {Object.entries(CATEGORY).map(([key, c]) => (
              <option key={key} value={key}>{c.filter}</option>
            ))}
          </Select>
          <Select aria-label="Status" value={status} onChange={(e) => change(setStatus)(e.target.value)} className="w-44!">
            <option value="">All statuses</option>
            {(['PAID', 'PENDING', 'FAILED', 'EXPIRED'] as const).map((s) => (
              <option key={s} value={s}>{titleCase(s)}</option>
            ))}
            <option value={UNPAID}>Failed or expired</option>
          </Select>
          {filtered && <Button variant="ghost" size="sm" onClick={clear}>Clear</Button>}
        </div>
        {error ? (
          <div className="p-4"><ErrorBox error={error} retry={reload} /></div>
        ) : loading && !data ? (
          <Loading />
        ) : (
          <>
            <Table
              head={['Date & time', 'Dealership', 'Type', 'Item', 'Method', 'Amount', 'Status', 'Transaction ID']}
              empty={!data?.items.length && <Empty title={filtered ? 'No payments match these filters' : 'No payments yet'} />}
            >
              {data?.items.map((p) => (
                <tr
                  key={`${p.source}:${p.id}`}
                  tabIndex={0}
                  onClick={() => setOpen(p)}
                  onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setOpen(p)}
                  className="cursor-pointer hover:bg-slate-50"
                >
                  <Td className="whitespace-nowrap text-xs">{dateTime(p.date)}</Td>
                  <Td><DealerName p={p} /></Td>
                  <Td className="whitespace-nowrap"><Badge color={CATEGORY[p.category].color}>{CATEGORY[p.category].label}</Badge></Td>
                  <Td className="min-w-[160px] max-w-[280px]">{p.item}</Td>
                  <Td className="whitespace-nowrap">{methodName(p)} {p.test && <Badge color="amber">Test</Badge>}</Td>
                  <Td className="whitespace-nowrap font-semibold">
                    {amount(p)}
                    {per(p) && <div className="text-xs font-normal text-slate-500">{per(p)}</div>}
                  </Td>
                  <Td>
                    <PaymentStatus status={p.status} />
                    {overdue(p) && <div className="mt-1 text-xs text-slate-500">Checkout closed</div>}
                    {p.note && <div className="mt-1 max-w-[220px] text-xs font-semibold text-red-700">{p.note}</div>}
                  </Td>
                  <Td><CopyId value={p.ref} /></Td>
                </tr>
              ))}
            </Table>
            {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
          </>
        )}
      </Card>
      <PaymentDrawer payment={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function Rows({ title, rows }: { title: string; rows: [label: string, value: React.ReactNode][] }) {
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) return null;
  return (
    <section>
      <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">{title}</h3>
      <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {shown.map(([label, v]) => (
          <div key={label} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:gap-4">
            <dt className="shrink-0 text-slate-500 sm:w-40">{label}</dt>
            <dd className="min-w-0 whitespace-pre-line break-words text-slate-900">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** where a waiting payment is approved (this page changes nothing) */
function NextStep({ p }: { p: PaymentDetail }) {
  if (p.status !== 'PENDING' || (p.source === 'purchase' && p.method !== 'zelle')) return null;
  const [href, page, text] =
    p.source === 'quote'
      ? ['/platform/design-requests', 'Design & SEO requests', p.reportedAt ? 'The dealer says this is paid. Check that the money arrived, then mark it as paid in' : 'The dealer has not paid this quote yet. Manage it in']
      : ['/platform/themes', 'Themes & releases', p.source === 'request' ? 'The dealer asked to unlock this design. Approve it in' : 'This Zelle transfer is waiting for your check in'];
  return (
    <p className="rounded-xl bg-amber-50 p-4 text-amber-900">
      {text} <Link href={href} className="font-semibold underline">{page}</Link>.
    </p>
  );
}

function PaymentDrawer({ payment, onClose }: { payment: Payment | null; onClose: () => void }) {
  const { data, error, reload } = useApi<PaymentDetail>(payment ? `/platform/payments/${payment.source}/${payment.id}` : null);
  const p = payment && data?.id === payment.id ? data : null; // never the previous payment while the next one loads
  const idRow = (v?: string | null) => v && <CopyId value={v} full />;
  const at = (d?: string | null) => d && dateTime(d);
  return (
    <Drawer open={!!payment} onClose={onClose} title={payment ? `${payment.item} · ${amount(payment)}` : ''}>
      {error ? (
        <ErrorBox error={error} retry={reload} />
      ) : !p ? (
        <Loading />
      ) : (
        <div className="space-y-6 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <PaymentStatus status={p.status} />
            <Badge color={CATEGORY[p.category].color}>{CATEGORY[p.category].label}</Badge>
            {p.test && <Badge color="amber">Test payment</Badge>}
          </div>
          {p.note && <p className="rounded-xl border border-red-200 bg-red-50 p-4 font-semibold text-red-800">{p.note}</p>}
          {overdue(p) && (
            <p className="rounded-xl bg-slate-50 p-4 text-slate-600">
              The checkout page has closed, but {methodName(p)} sent no result for this payment. The dealer most likely left without paying. If they say they paid, look up the ID below in {methodName(p)}.
            </p>
          )}
          <NextStep p={p} />
          <Rows
            title="Payment"
            rows={[
              ['Dealership', <DealerName key="d" p={p} />],
              ['Item', p.item],
              ['Request', p.requestTitle && `${p.requestTitle} (${titleCase(p.requestStatus || '')})`],
              ['Amount', `${amount(p)}${per(p) && ` ${per(p)}`}`],
              ['Method', p.method === 'manual' ? 'Manual (paid outside the website)' : methodName(p)],
              ['Requested by', p.startedBy],
              ['Quote made by', p.createdBy],
              [p.source === 'quote' ? 'Marked paid by' : 'Reviewed by', p.reviewedBy],
              ['Design access', p.source !== 'quote' && (p.unlockedAt ? `Unlocked ${dateTime(p.unlockedAt)}` : 'Not unlocked')],
            ]}
          />
          <Rows
            title="IDs"
            rows={[
              ['Stripe session', idRow(p.stripeSessionId)],
              ['Payment intent', idRow(p.stripePaymentIntentId)],
              [`${methodName(p)} order`, idRow(p.externalOrderId)],
              [`${methodName(p)} payment`, idRow(p.externalPaymentId)],
              ['Payment reference', idRow(p.reference)],
              ['Our record ID', idRow(p.id)],
            ]}
          />
          <Rows
            title="Dates"
            rows={[
              ['Created', at(p.createdAt)],
              ['Sent to dealer', at(p.sentAt)],
              ['Checkout closes', at(p.expiresAt)],
              ['Dealer reported it', at(p.reportedAt)],
              ['Paid', at(p.paidAt)],
              ['Reviewed', at(p.reviewedAt)],
              ['Last change', at(p.updatedAt)],
            ]}
          />
          <Rows
            title="Notes"
            rows={[
              ['From the dealer', p.dealerNote],
              ['Screenshot', p.hasProof && 'Sent. Open it in Themes & releases › Payments.'],
              ['From our team', p.adminNote],
            ]}
          />
          {!!p.events?.length && (
            <section>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Messages from {methodName(p)}</h3>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {p.events.map((e) => (
                  <li key={e.id} className="px-4 py-2.5">
                    <div className="flex flex-wrap justify-between gap-x-4">
                      <span className="break-all font-mono text-xs text-slate-900">{e.type}</span>
                      <span className="text-xs text-slate-500">{dateTime(e.processedAt)}</span>
                    </div>
                    <div className="mt-0.5 break-all font-mono text-[11px] text-slate-400">{e.id}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
