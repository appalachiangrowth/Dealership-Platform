'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Clock, Copy, CreditCard, DollarSign, Info, Landmark, Loader2, Lock, ShieldCheck, Wallet } from 'lucide-react';
import { api } from '@/lib/api';
import { usSpelling } from '@/lib/spelling';
import { useToast } from '@/components/toast';
import { Badge, Button, Field, Input, Modal, Textarea, cx } from '@/components/ui';

export type PayMethod = 'stripe' | 'paypal' | 'square' | 'zelle';
/** how a payment ended up: unlocked, or taken but still being confirmed by the provider */
export type PayResult = { unlocked: boolean; status: string; purchaseId: string; themeId: string; themeName: string };

const METHODS: { id: PayMethod; name: string; sub: string; color: string; Icon: typeof CreditCard }[] = [
  { id: 'stripe', name: 'Card, Apple Pay, Google Pay or bank', sub: 'Secure checkout by Stripe', color: 'text-indigo-700 bg-indigo-50', Icon: CreditCard },
  { id: 'paypal', name: 'PayPal or Venmo', sub: 'PayPal balance, Venmo, or Pay in 4', color: 'text-blue-700 bg-blue-50', Icon: Wallet },
  { id: 'square', name: 'Cash App or card', sub: 'Secure checkout by Square', color: 'text-emerald-700 bg-emerald-50', Icon: DollarSign },
  { id: 'zelle', name: 'Zelle', sub: 'Send it from your bank app; we confirm it by hand', color: 'text-violet-700 bg-violet-50', Icon: Landmark },
];

/** the online methods of a design (an API without PayPal / Square / Zelle only says "online" for Stripe) */
export const payMethodsOf = (t: any): PayMethod[] => t?.access?.methods || (t?.access?.online ? ['stripe'] : []);

/**
 * "Unlock this design": the four ways to pay. Nothing here decides that a design is paid: Stripe and Square open their
 * own pages, PayPal is captured by the server, and Zelle waits for the platform team. Only the design id is sent.
 */
export function PayDesignModal({
  theme,
  payments,
  instructions,
  testMode,
  onClose,
  onRedirect,
  onPaid,
  onChanged,
}: {
  theme: any;
  payments: any;
  instructions?: string;
  /** Stripe Sandbox */
  testMode: boolean;
  onClose: () => void;
  /** opens the Stripe / Square payment page */
  onRedirect: (theme: any, method: 'stripe' | 'square') => Promise<void>;
  onPaid: (r: PayResult) => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const methods = payMethodsOf(theme);
  const zelle = theme.access.zelle;
  const [method, setMethod] = useState<PayMethod | ''>('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [done, setDone] = useState<'' | 'zelle' | 'request'>('');
  const chosen = METHODS.find((m) => m.id === method);
  const test = (m: PayMethod) => (m === 'stripe' ? testMode : (m === 'paypal' || m === 'square') && payments?.[m]?.mode === 'test');

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const sendZelle = () =>
    run(async () => {
      if (reference.trim().length < 4) throw new Error('Enter the confirmation number of your Zelle transfer.');
      if (proof && proof.size > 10 * 1024 * 1024) throw new Error('The screenshot is larger than 10 MB. Choose a smaller picture.');
      const form = new FormData();
      form.append('themeId', theme.id);
      form.append('reference', reference.trim());
      form.append('note', note.trim());
      if (proof) form.append('proof', proof);
      await api('/dealer/design/checkout/zelle', { form });
      setDone('zelle');
      onChanged();
    });

  const sendRequest = () =>
    run(async () => {
      await api('/dealer/design/request', { body: { themeId: theme.id, note: note.trim() } });
      setDone('request');
      onChanged();
    });

  const checking = done === 'zelle' || zelle?.status === 'CHECKING';
  const footer =
    done || checking ? (
      <Button onClick={onClose}>Done</Button>
    ) : (
      <>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        {!methods.length ? (
          <Button onClick={sendRequest} loading={busy}>
            Send request
          </Button>
        ) : method === 'zelle' ? (
          <Button onClick={sendZelle} loading={busy} disabled={reference.trim().length < 4}>
            I sent the payment
          </Button>
        ) : method === 'paypal' ? null : (
          <Button disabled={!method} loading={busy} onClick={() => run(() => onRedirect(theme, method as 'stripe' | 'square'))}>
            <Lock className="h-3.5 w-3.5" />
            {method ? `Pay ${theme.access.label}` : 'Choose how to pay'}
          </Button>
        )}
      </>
    );

  return (
    <Modal open onClose={onClose} size="lg" title={`Unlock ${theme.name}`} footer={footer}>
      <div className="mb-4 flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-3">
        <span className="min-w-0">
          <b className="block text-slate-900">{theme.name}</b>
          <span className="line-clamp-2 text-xs text-slate-500">{usSpelling(theme.description)}</span>
        </span>
        <b className="shrink-0 text-lg text-slate-900">{theme.access.label}</b>
      </div>

      {checking ? (
        <Notice icon={<Clock className="mt-0.5 h-5 w-5 shrink-0" />} title="We are checking your Zelle payment" tone="blue">
          {theme.name} is unlocked as soon as we find the transfer{zelle?.reference || reference ? ` (confirmation number ${zelle?.reference || reference.trim()})` : ''}. You do not
          need to do anything else.
        </Notice>
      ) : done === 'request' ? (
        <Notice icon={<Check className="mt-0.5 h-5 w-5 shrink-0" />} title="Request sent" tone="green">
          We will contact you to complete the payment. {theme.name} is unlocked as soon as it is confirmed.
        </Notice>
      ) : !methods.length ? (
        <>
          <p>This design cannot be paid online right now. Send us a request and we will arrange the payment with you.</p>
          {instructions && <p className="mt-3 whitespace-pre-line rounded-xl border border-slate-200 p-3 text-slate-700">{instructions}</p>}
          <Field label="Message (optional)" className="mt-4">
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </>
      ) : (
        <>
          {zelle?.status === 'REJECTED' && (
            <div className="mb-4">
              <Notice icon={<Info className="mt-0.5 h-5 w-5 shrink-0" />} title="Your Zelle payment was not confirmed" tone="amber">
                {zelle.reason && <span className="block whitespace-pre-line">“{zelle.reason}”</span>}
                You can send the details again or pay another way.
              </Notice>
            </div>
          )}
          <div className="space-y-2" role="radiogroup" aria-label="Payment method">
            {METHODS.map((m) => {
              const on = method === m.id;
              const available = methods.includes(m.id);
              return (
                <div key={m.id} className={cx('rounded-xl border transition', on ? 'border-blue-600 ring-1 ring-blue-600' : 'border-slate-200', available && !on && 'hover:border-slate-300 hover:bg-slate-50')}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={!available || busy}
                    onClick={() => setMethod(m.id)}
                    className="flex w-full items-center gap-3 px-3 py-3 text-left disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', m.color)}>
                      <m.Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <b className="text-sm text-slate-900">{m.name}</b>
                        {available && test(m.id) && <Badge color="amber">Test mode</Badge>}
                      </span>
                      <span className="block text-xs text-slate-500">{available ? m.sub : 'Not available right now'}</span>
                    </span>
                    <span className={cx('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300')}>
                      {on && <Check className="h-3 w-3" />}
                    </span>
                  </button>
                  {on && m.id === 'paypal' && (
                    <div className="px-3 pb-3">
                      <PaypalButtons theme={theme} info={payments?.paypal} onPaid={onPaid} />
                    </div>
                  )}
                  {on && m.id === 'zelle' && (
                    <div className="space-y-4 border-t border-slate-100 px-3 pb-4 pt-3">
                      <div>
                        <p className="mb-2 font-semibold text-slate-900">1. Send the payment in your bank app</p>
                        <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                          <CopyRow label="Send to" value={payments?.zelle?.recipient} />
                          <CopyRow label="Name" value={payments?.zelle?.name} />
                          <CopyRow label="Amount" value={theme.access.label} copy={Number(theme.access.price).toFixed(2)} />
                        </dl>
                        {payments?.zelle?.note && <p className="mt-2 text-xs text-slate-500">{payments.zelle.note}</p>}
                      </div>
                      <div className="space-y-3">
                        <p className="font-semibold text-slate-900">2. Tell us about the transfer</p>
                        <Field label="Confirmation number" hint="Your bank shows it after the transfer is sent">
                          <Input value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} autoComplete="off" />
                        </Field>
                        <Field label="Screenshot (optional)">
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => setProof(e.target.files?.[0] || null)}
                            className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-slate-700 hover:file:bg-slate-200"
                          />
                        </Field>
                        <Field label="Note (optional)">
                          <Textarea rows={2} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="For example, the name on the bank account" />
                        </Field>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500">
            <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-600" />
            {chosen?.id === 'zelle' ? 'The design is unlocked after we confirm the transfer.' : 'The design is unlocked as soon as the payment is confirmed. We never see your card details.'}
          </p>
        </>
      )}
    </Modal>
  );
}

const TONE = { blue: 'border-blue-200 bg-blue-50 text-blue-900', green: 'border-emerald-200 bg-emerald-50 text-emerald-900', amber: 'border-amber-200 bg-amber-50 text-amber-900' };
function Notice({ icon, title, tone, children }: { icon: React.ReactNode; title: string; tone: keyof typeof TONE; children: React.ReactNode }) {
  return (
    <div role="status" className={cx('flex items-start gap-3 rounded-xl border p-3.5 text-sm', TONE[tone])}>
      {icon}
      <div className="min-w-0 break-words">
        <b className="block">{title}</b>
        {children}
      </div>
    </div>
  );
}

function CopyRow({ label, value, copy }: { label: string; value?: string; copy?: string }) {
  const [ok, setOk] = useState(false);
  if (!value) return null;
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <dt className="w-16 shrink-0 text-xs text-slate-500">{label}</dt>
      <dd className="min-w-0 flex-1 break-all font-semibold text-slate-900">{value}</dd>
      <button
        type="button"
        aria-label={`Copy ${label.toLowerCase()}`}
        className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        onClick={() => {
          navigator.clipboard?.writeText(copy || value).then(
            () => {
              setOk(true);
              setTimeout(() => setOk(false), 1500);
            },
            () => undefined,
          );
        }}
      >
        {ok ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}

/* ───────────────── PayPal, Venmo, Pay Later: PayPal's own buttons ───────────────── */

type PaypalInfo = { clientId: string; mode: 'test' | 'live' };
let sdk: { src: string; ready: Promise<any> } | null = null;

/** PayPal's script, only when a dealer picks PayPal. The client id is public (it names the shop, it opens nothing). */
function loadPaypal(info: PaypalInfo, currency: string): Promise<any> {
  const q = new URLSearchParams({ 'client-id': info.clientId, currency, intent: 'capture', components: 'buttons', 'enable-funding': 'venmo,paylater', 'disable-funding': 'card,credit' });
  if (info.mode === 'test') q.set('buyer-country', 'US'); // Venmo and Pay in 4 in the PayPal sandbox
  const src = `https://www.paypal.com/sdk/js?${q}`;
  if (sdk?.src === src) return sdk.ready;
  const ready = new Promise<any>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.dataset.namespace = 'paypalDesigns';
    s.onload = () => ((window as any).paypalDesigns ? resolve((window as any).paypalDesigns) : reject(new Error('PayPal did not start')));
    s.onerror = () => {
      s.remove();
      reject(new Error('PayPal could not be loaded'));
    };
    document.head.appendChild(s);
  });
  sdk = { src, ready };
  ready.catch(() => {
    sdk = null; // try again next time
  });
  return ready;
}

function PaypalButtons({ theme, info, onPaid }: { theme: any; info?: PaypalInfo | null; onPaid: (r: PayResult) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const paid = useRef(onPaid);
  paid.current = onPaid;
  const [state, setState] = useState<'loading' | 'ready' | 'capturing' | 'failed'>('loading');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!info) return;
    let alive = true;
    let buttons: any = null;
    let told = ''; // the server's own message, shown instead of PayPal's technical one
    setState('loading');
    setError('');
    loadPaypal(info, theme.access.currency || 'USD')
      .then((paypal) => {
        if (!alive || !box.current) return;
        buttons = paypal.Buttons({
          style: { layout: 'vertical', shape: 'rect', height: 42 },
          createOrder: async () => {
            setError('');
            told = '';
            try {
              return (await api('/dealer/design/checkout/paypal', { body: { themeId: theme.id } })).orderId;
            } catch (e) {
              told = (e as Error).message;
              throw e;
            }
          },
          onApprove: async (data: { orderID: string }, actions: any) => {
            setState('capturing');
            try {
              const r = await api('/dealer/design/checkout/paypal/capture', { body: { orderId: data.orderID } });
              // the bank declined: PayPal lets the dealer pick another way to pay
              if (r.restart) {
                if (alive) setState('ready');
                return actions.restart();
              }
              if (r.status === 'FAILED' && !r.unlocked) throw new Error('The payment did not go through. Please try again or choose another way to pay.');
              paid.current(r);
            } catch (e) {
              if (!alive) return;
              setError((e as Error).message);
              setState('ready');
            }
          },
          onError: () => {
            if (!alive) return;
            setError(told || 'PayPal could not complete the payment. Please try again or choose another way to pay.');
            setState('ready');
          },
        });
        return buttons.render(box.current).then(() => alive && setState('ready'));
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
      buttons?.close?.()?.catch?.(() => undefined);
    };
  }, [theme.id, theme.access.currency, info?.clientId, info?.mode, attempt]);

  if (state === 'failed')
    return (
      <div className="text-xs text-slate-600">
        PayPal could not be loaded. An ad blocker may be stopping it.{' '}
        <button type="button" className="font-semibold text-blue-700 hover:underline" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  return (
    <>
      {(state === 'loading' || state === 'capturing') && (
        <p className="flex items-center gap-2 py-3 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> {state === 'loading' ? 'Loading PayPal…' : 'Confirming your payment…'}
        </p>
      )}
      <div ref={box} className={cx(state === 'capturing' && 'pointer-events-none opacity-40')} />
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {error}
        </p>
      )}
    </>
  );
}
