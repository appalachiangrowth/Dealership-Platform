'use client';

import { useState } from 'react';
import { BadgeCheck, Clock } from 'lucide-react';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Badge, Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import type { RequestQuote, ThreadData } from '@/components/RequestThread';

const CURRENCIES = ['USD', 'PKR', 'CAD', 'GBP', 'EUR', 'AED'];
type Form = { amount: string; currency: string; billing: RequestQuote['billing']; planLabel: string; notes: string };
const EMPTY: Form = { amount: '', currency: 'USD', billing: 'ONE_TIME', planLabel: '', notes: '' };

/** Design requests › Payment: pitch a price (draft → sent), withdraw it, and confirm that it was paid */
export function RequestPayment({ path, quotes, onData }: { /** '/platform/design-requests/<id>' */ path: string; quotes: RequestQuote[]; onData: (d: ThreadData) => void }) {
  const toast = useToast();
  const billing = useSession().canPlatform('billing_manage');
  const open = quotes.find((q) => q.status !== 'PAID');
  const paid = quotes.filter((q) => q.status === 'PAID');
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState('');
  const [ask, setAsk] = useState<'' | 'paid' | 'withdraw'>('');

  async function run(what: string, call: () => Promise<ThreadData>, ok: string) {
    setBusy(what);
    try {
      onData(await call());
      setForm(null);
      setAsk('');
      toast.ok(ok);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  const save = (send: boolean) =>
    run(
      send ? 'send' : 'draft',
      () => api<ThreadData>(open ? `${path}/quotes/${open.id}` : `${path}/quotes`, { method: open ? 'PATCH' : 'POST', body: { ...form, amount: form!.amount.replace(/,/g, '').trim(), send } }),
      send ? 'Payment sent to the dealer' : 'Draft saved. The dealer does not see it yet.',
    );

  return (
    <div className="space-y-3">
      {form ? (
        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_112px] gap-2">
            <Field label="Amount">
              <Input inputMode="decimal" autoFocus value={form.amount} placeholder="250.00" onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            </Field>
            <Field label="Currency">
              <Select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Billing">
            <Select value={form.billing} onChange={(e) => setForm({ ...form, billing: e.target.value as Form['billing'] })}>
              <option value="ONE_TIME">One-time</option>
              <option value="MONTHLY">Monthly</option>
              <option value="YEARLY">Yearly</option>
            </Select>
          </Field>
          <Field label="Plan name">
            <Input value={form.planLabel} maxLength={120} placeholder="Service page with form" onChange={(e) => setForm({ ...form, planLabel: e.target.value })} />
          </Field>
          <Field label="Notes for the dealer">
            <Textarea rows={3} value={form.notes} maxLength={2000} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!form.amount.trim() || !!busy} loading={busy === 'send'} onClick={() => void save(true)}>
              Send to dealer
            </Button>
            <Button size="sm" variant="secondary" disabled={!form.amount.trim() || !!busy} loading={busy === 'draft'} onClick={() => void save(false)}>
              Save draft
            </Button>
            <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => setForm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : open ? (
        <div className="space-y-2.5 rounded-xl border border-slate-200 p-3">
          <div className="flex items-center justify-between gap-2">
            <b className="text-base text-slate-900">{open.label}</b>
            <Badge color={open.status === 'SENT' ? 'violet' : 'slate'}>{open.status === 'SENT' ? 'Sent' : 'Draft'}</Badge>
          </div>
          {open.planLabel && <p className="font-medium text-slate-800">{open.planLabel}</p>}
          {open.notes && <p className="whitespace-pre-line text-slate-600">{open.notes}</p>}
          {open.paymentReportedAt && (
            <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 p-2 text-amber-900">
              <Clock className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                The dealer sent it {dateTime(open.paymentReportedAt)}. Confirmation number <b className="break-all">{open.paymentReference}</b>
              </span>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {open.status === 'DRAFT' ? (
              <>
                <Button size="sm" onClick={() => setForm({ amount: String(open.amount), currency: open.currency, billing: open.billing, planLabel: open.planLabel, notes: open.notes })}>
                  Edit or send
                </Button>
                <Button size="sm" variant="secondary" loading={busy === 'cancel'} onClick={() => void run('cancel', () => api(`${path}/quotes/${open.id}/cancel`, { method: 'POST', body: {} }), 'Draft deleted')}>
                  Delete draft
                </Button>
              </>
            ) : (
              <>
                {billing && (
                  <Button size="sm" variant="success" onClick={() => setAsk('paid')}>
                    Mark as paid
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => setAsk('withdraw')}>
                  Withdraw
                </Button>
              </>
            )}
          </div>
        </div>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => setForm(EMPTY)}>
          Assign a payment
        </Button>
      )}
      {paid.map((q) => (
        <div key={q.id} className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
          <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <b>{q.label}</b> paid {q.planLabel && `for ${q.planLabel}`}
            <span className="block text-xs">
              Confirmed {dateTime(q.paidAt)} by {q.paidBy}
            </span>
          </span>
        </div>
      ))}
      <Modal
        open={!!ask && !!open}
        onClose={() => !busy && setAsk('')}
        title={ask === 'paid' ? 'Mark as paid?' : 'Withdraw this payment?'}
        footer={
          <>
            <Button variant="secondary" disabled={!!busy} onClick={() => setAsk('')}>
              Cancel
            </Button>
            {ask === 'paid' ? (
              <Button variant="success" loading={!!busy} onClick={() => void run('paid', () => api(`${path}/quotes/${open!.id}/paid`, { method: 'POST', body: {} }), 'Marked as paid. The request is now in progress.')}>
                Mark as paid
              </Button>
            ) : (
              <Button variant="danger" loading={!!busy} onClick={() => void run('cancel', () => api(`${path}/quotes/${open!.id}/cancel`, { method: 'POST', body: {} }), 'Payment withdrawn')}>
                Withdraw
              </Button>
            )}
          </>
        }
      >
        {ask === 'paid' ? (
          <p className="text-sm">
            First check that <b>{open?.label}</b> really arrived{open?.paymentReference ? <> with confirmation number <b className="break-all">{open.paymentReference}</b></> : ''}. The dealer sees it as paid and the request moves to In progress.
          </p>
        ) : (
          <p className="text-sm">
            The dealer can no longer pay <b>{open?.label}</b>.{open?.paymentReportedAt ? ' They already told us they sent it, so check your account first.' : ''} You can assign a new payment afterwards.
          </p>
        )}
      </Modal>
    </div>
  );
}
