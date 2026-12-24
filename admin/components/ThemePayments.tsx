'use client';

import { useState } from 'react';
import { ImageIcon } from 'lucide-react';
import { API_URL, api, auth } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useToast } from '@/components/toast';
import { Badge, Button, Card, Field, Loading, Modal, StatusBadge, Table, Td, Textarea } from '@/components/ui';

export const PAYMENTS_PATH = '/platform/theme-payments';
const PROVIDER: Record<string, string> = { stripe: 'Stripe', paypal: 'PayPal', square: 'Square', zelle: 'Zelle' };

/** Themes & releases › Payments: payments for paid themes; a Zelle transfer is marked as paid here after it was found in the bank account */
export function ThemePayments({ payments }: { payments: { data: any[] | null; setData: (d: any[]) => void; error?: string } }) {
  const toast = useToast();
  const [review, setReview] = useState<{ p: any; action: 'approve' | 'reject' } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [picture, setPicture] = useState('');

  if (payments.error) return <Card>{payments.error}</Card>;
  if (!payments.data) return <Loading />;

  const closePicture = () => {
    URL.revokeObjectURL(picture);
    setPicture('');
  };

  async function openProof(id: string) {
    setBusy(id);
    try {
      const res = await fetch(`${API_URL}${PAYMENTS_PATH}/${id}/proof`, { headers: { Authorization: `Bearer ${auth.token()}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || 'The screenshot could not be loaded.');
      setPicture(URL.createObjectURL(await res.blob()));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function decide() {
    if (!review) return;
    setBusy('review');
    try {
      payments.setData(await api(`${PAYMENTS_PATH}/${review.p.id}/${review.action}`, { body: { note } }));
      toast.ok(review.action === 'approve' ? `${review.p.themeName} is unlocked for ${review.p.tenantName}` : 'Payment rejected');
      window.dispatchEvent(new Event('pa:theme-payments'));
      setReview(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const start = (p: any, action: 'approve' | 'reject') => {
    setNote('');
    setReview({ p, action });
  };

  return (
    <>
      <Card pad={false}>
        {!payments.data.length ? (
          <p className="p-6 text-sm text-slate-500">No theme payments yet. Card, PayPal and Square payments unlock the theme by themselves; Zelle transfers wait here for your check.</p>
        ) : (
          <Table head={['Dealership', 'Theme', 'Amount', 'Method', 'Confirmation', 'Date', 'Status', '']}>
            {payments.data.map((p) => (
              <tr key={p.id}>
                <Td>
                  <b>{p.tenantName}</b>
                  <div className="text-xs text-slate-500">{p.initiatedBy}</div>
                </Td>
                <Td>{p.themeName}</Td>
                <Td className="whitespace-nowrap">
                  {p.currency} {p.amount.toFixed(2)}
                </Td>
                <Td>
                  {PROVIDER[p.provider] || p.provider} {!p.livemode && <Badge color="amber">Test</Badge>}
                </Td>
                <Td className="max-w-xs text-xs">
                  <span className="break-all font-mono">{p.reference || '—'}</span>
                  {p.reusedReference && <div className="mt-1 font-semibold text-red-700">This number was already sent for another payment</div>}
                  {p.payerNote && <div className="mt-1 whitespace-pre-line text-slate-600">{p.payerNote}</div>}
                  {p.hasProof && (
                    <button type="button" disabled={busy === p.id} onClick={() => openProof(p.id)} className="mt-1 inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline disabled:opacity-50">
                      <ImageIcon className="h-3.5 w-3.5" /> Screenshot
                    </button>
                  )}
                  {p.note && <div className="mt-1 font-semibold text-red-700">{p.note}</div>}
                  {p.reviewNote && <div className="mt-1 text-slate-400">→ {p.reviewNote}</div>}
                </Td>
                <Td className="whitespace-nowrap text-xs">{dateTime(p.paidAt || p.createdAt)}</Td>
                <Td>
                  <StatusBadge status={p.provider === 'zelle' && p.status === 'FAILED' ? 'REJECTED' : p.status} />
                  {p.reviewedBy && <div className="mt-1 text-xs text-slate-400">{p.reviewedBy}</div>}
                </Td>
                <Td className="whitespace-nowrap">
                  {p.provider === 'zelle' && p.status === 'PENDING' && (
                    <>
                      <Button size="sm" variant="success" onClick={() => start(p, 'approve')}>
                        Mark as paid
                      </Button>{' '}
                      <Button size="sm" variant="secondary" onClick={() => start(p, 'reject')}>
                        Reject
                      </Button>
                    </>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Modal
        open={!!review}
        onClose={() => busy !== 'review' && setReview(null)}
        title={review?.action === 'approve' ? 'Mark as paid?' : 'Reject this payment?'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setReview(null)} disabled={busy === 'review'}>
              Cancel
            </Button>
            <Button variant={review?.action === 'approve' ? 'success' : 'danger'} loading={busy === 'review'} disabled={review?.action === 'reject' && !note.trim()} onClick={decide}>
              {review?.action === 'approve' ? 'Mark as paid' : 'Reject'}
            </Button>
          </>
        }
      >
        {review && (
          <div className="space-y-3 text-sm">
            <p>
              {review.action === 'approve' ? (
                <>
                  First check in the bank account that <b>{review.p.currency} {review.p.amount.toFixed(2)}</b> arrived with confirmation number <b className="break-all">{review.p.reference}</b>. A screenshot alone is not proof. This unlocks{' '}
                  <b>{review.p.themeName}</b> for <b>{review.p.tenantName}</b>.
                </>
              ) : (
                <>
                  <b>{review.p.themeName}</b> stays locked for <b>{review.p.tenantName}</b>. They can send the details again or pay another way.
                </>
              )}
            </p>
            <Field label={review.action === 'approve' ? 'Note (optional)' : 'Reason (the dealer sees it)'}>
              <Textarea rows={2} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
        )}
      </Modal>
      <Modal open={!!picture} onClose={closePicture} title="Zelle screenshot">
        {picture && <img src={picture} alt="Zelle transfer sent by the dealer" className="mx-auto max-h-[70vh] w-auto rounded-lg" />}
      </Modal>
    </>
  );
}
