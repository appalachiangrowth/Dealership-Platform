'use client';

import { useEffect, useRef, useState } from 'react';
import { BadgeCheck, Check, Eye, Info, Loader2, Lock, RotateCcw, Sparkles, Undo2, X } from 'lucide-react';
import { api, mediaUrl, siteUrl } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { usSpelling } from '@/lib/spelling';
import { useTenant } from '@/components/DealerShell';
import { useToast } from '@/components/toast';
import { Badge, Button, ErrorBox, Field, Input, Loading, cx } from '@/components/ui';
import { LivePreview, SiteThumbnail, type LivePreviewHandle } from '@/components/LivePreview';
import { DesignSubNav } from '@/components/DesignRequests';
import { PayDesignModal, payMethodsOf, type PayResult } from '@/components/PayDesign';
import { isSquareCheckoutUrl, isStripeCheckoutUrl, publishableMode } from '@/lib/stripe-mode';

type Slot = { key: string; label: string; default: string; hint: string };

/** after a payment: what the banner at the top shows */
type PayReturn =
  | { kind: 'checking' }
  | { kind: 'unlocked'; themeId: string; themeName: string }
  | { kind: 'slow'; themeName: string }
  | { kind: 'canceled' }
  | { kind: 'error'; message: string };

/** Design picture: the saved preview image, or a live picture of the design when there is no image. */
function DesignPicture({ src, alt, live }: { src: string; alt: string; live: string }) {
  const [failed, setFailed] = useState(!src);
  useEffect(() => setFailed(!src), [src]);
  if (failed) return <SiteThumbnail src={live} className="h-full w-full" />;
  return <img src={src} alt={alt} className="h-full w-full object-cover object-top" onError={() => setFailed(true)} />;
}

export default function DesignPage() {
  const { data, setData, loading, error, reload } = useApi('/dealer/design');
  const { tenant } = useTenant();
  const toast = useToast();
  const [colors, setColors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [request, setRequest] = useState<any>(null);
  const [previewId, setPreviewId] = useState(''); // a design being tried (not activated)
  const [payReturn, setPayReturn] = useState<PayReturn | null>(null);
  const preview = useRef<LivePreviewHandle>(null);

  const stopWatching = useRef<() => void>(() => undefined);
  /** waits until the server has confirmed a payment (webhook or its own check) — this page never unlocks anything */
  function watchPayment(query: string, themeName = '') {
    stopWatching.current();
    setPayReturn({ kind: 'checking' });
    let stop = false;
    let tries = 0;
    let name = themeName;
    const poll = async () => {
      if (stop) return;
      tries++;
      try {
        const r = await api(`/dealer/design/checkout/status?${query}`);
        if (stop) return;
        name = r.themeName || name;
        if (r.unlocked) {
          setPayReturn({ kind: 'unlocked', themeId: r.themeId, themeName: r.themeName });
          toast.ok(`${r.themeName} is unlocked`);
          reload();
          return;
        }
        if (r.status === 'FAILED' || r.status === 'EXPIRED') {
          setPayReturn({ kind: 'error', message: 'The payment was not completed, so the design is still locked. If you were charged, please contact us.' });
          return;
        }
      } catch (e) {
        if (stop) return;
        if (tries >= 3) {
          setPayReturn({ kind: 'error', message: (e as Error).message || 'We could not check this payment.' });
          return;
        }
      }
      if (tries >= 30) setPayReturn({ kind: 'slow', themeName: name });
      else setTimeout(poll, 2000);
    };
    stopWatching.current = () => {
      stop = true;
    };
    poll();
  }

  // back from a payment page: ?payment=success&session_id=… (Stripe), &purchase=… (Square), or ?payment=canceled.
  // The address is cleaned at once.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const payment = q.get('payment');
    if (payment) {
      const sessionId = q.get('session_id') || '';
      const purchase = (q.get('purchase') || '').match(/^[0-9a-f-]{36}/)?.[0] || '';
      window.history.replaceState(window.history.state, '', window.location.pathname);
      if (payment === 'canceled') setPayReturn({ kind: 'canceled' });
      else if (payment === 'success' && /^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId)) watchPayment(`session_id=${encodeURIComponent(sessionId)}`);
      else if (payment === 'success' && purchase) watchPayment(`purchase=${purchase}`);
    }
    return () => stopWatching.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (data) setColors(data.colors.values || {});
  }, [data]);

  const currentId: string = data?.current?.themeId || data?.catalog?.find((t: any) => t.active)?.id || '';
  const showingCurrent = !previewId || previewId === currentId;

  // color pickers → the preview changes at once (saved only with "Save colors")
  useEffect(() => {
    if (!data || !showingCurrent) return;
    const t = setTimeout(() => preview.current?.send({ pa: 'colors', colors: withDefaults(colors, data.colors.slots) }), 60);
    return () => clearTimeout(t);
  }, [colors, data, showingCurrent]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data || !tenant) return null;
  const slots: Slot[] = data.colors.slots || [];
  const saved: Record<string, string> = data.colors.values || {};
  const colorsChanged = slots.some((s) => (colors[s.key] || '').toUpperCase() !== (saved[s.key] || '').toUpperCase());
  const tried = data.catalog.find((t: any) => t.id === previewId);

  async function activate(id: string) {
    setBusy(id);
    try {
      setData(await api('/dealer/design/activate', { body: { themeId: id } }));
      setPreviewId('');
      toast.ok('Your website now uses this design');
      preview.current?.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function saveColors() {
    setBusy('colors');
    try {
      setData(await api('/dealer/design/colors', { method: 'PUT', body: { colors } }));
      toast.ok('Colors saved');
      preview.current?.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  /** Stripe / Square: the server creates the payment page for this design (it is sent only the design id) */
  async function payOnPage(t: any, method: 'stripe' | 'square') {
    const r = await api(`/dealer/design/checkout${method === 'square' ? '/square' : ''}`, { body: { themeId: t.id } });
    const sameSite = typeof r?.url === 'string' && r.url.startsWith(`${window.location.origin}/`);
    const ok = method === 'square' ? isSquareCheckoutUrl(r?.url) : isStripeCheckoutUrl(r?.url);
    if (!ok && !sameSite) throw new Error('Online payment is not available right now. Please try again in a few minutes.');
    window.location.assign(r.url);
  }

  /** PayPal: the server has taken the payment (or is waiting for PayPal to confirm it) */
  function paid(r: PayResult) {
    setRequest(null);
    if (r.unlocked) {
      stopWatching.current();
      setPayReturn({ kind: 'unlocked', themeId: r.themeId, themeName: r.themeName });
      toast.ok(`${r.themeName} is unlocked`);
      reload();
    } else watchPayment(`purchase=${r.purchaseId}`, r.themeName);
  }

  const testMode = (data.payments?.mode || publishableMode) === 'test';
  const unlockButton = (t: any) => (
    <Button size="sm" variant="success" onClick={() => setRequest(t)}>
      <Lock className="h-3.5 w-3.5" /> Unlock for {t.access.label}
    </Button>
  );
  /** waiting for the platform team: a Zelle transfer being checked, or a request for a design that is not sold online */
  const waiting = (t: any) => (t.access.zelle?.status === 'CHECKING' ? 'Checking your Zelle payment' : t.access.requested && !payMethodsOf(t).length ? 'Requested — waiting for confirmation' : '');

  const previewSrc = siteUrl(tenant, `index.html?pa_live=1&pa_tenant=${encodeURIComponent(tenant.id)}${showingCurrent ? '' : `&pa_theme_preview=${encodeURIComponent(previewId)}`}`);

  return (
    <div className="grid gap-6 lg:h-[calc(100vh-3rem)] lg:grid-cols-[minmax(360px,520px)_1fr]">
      {/* ---------------- designs + colors ---------------- */}
      <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 pb-4 pt-5">
          <div className="text-xs font-bold uppercase tracking-wider text-blue-700">Set up your website · Step 2 of 3</div>
          <h1 className="mt-1 font-heading text-xl font-extrabold text-slate-900">Design & colors</h1>
          <p className="mt-1 text-sm text-slate-500">Customize your website&apos;s design and colors.</p>
          {/* Theme & colors | Add Pages | Build Your Own Theme */}
          <DesignSubNav className="mt-3" />
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto bg-slate-50/60 px-4 py-4">
          {/* after a payment */}
          {payReturn && (
            <div
              role="status"
              className={cx(
                'flex items-start gap-3 rounded-xl border p-3.5 text-sm',
                payReturn.kind === 'unlocked'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : payReturn.kind === 'error'
                    ? 'border-rose-200 bg-rose-50 text-rose-900'
                    : payReturn.kind === 'canceled'
                      ? 'border-slate-200 bg-white text-slate-700'
                      : 'border-blue-200 bg-blue-50 text-blue-900',
              )}
            >
              {payReturn.kind === 'checking' ? (
                <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin" />
              ) : payReturn.kind === 'unlocked' ? (
                <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0" />
              ) : (
                <Info className="mt-0.5 h-5 w-5 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                {payReturn.kind === 'checking' && (
                  <>
                    <b className="block">Payment received — unlocking your design…</b>
                    This takes a few seconds. You can stay on this page.
                  </>
                )}
                {payReturn.kind === 'unlocked' && (
                  <>
                    <b className="block">{payReturn.themeName} is unlocked</b>
                    Thank you for your payment. The design is yours: use it now or any time later.
                    {payReturn.themeId !== currentId && (
                      <div className="mt-2">
                        <Button size="sm" onClick={() => activate(payReturn.themeId)} loading={busy === payReturn.themeId}>
                          Use {payReturn.themeName} now
                        </Button>
                      </div>
                    )}
                  </>
                )}
                {payReturn.kind === 'slow' && (
                  <>
                    <b className="block">Payment received</b>
                    {payReturn.themeName || 'Your design'} will be unlocked within a minute. Refresh this page shortly.
                  </>
                )}
                {payReturn.kind === 'canceled' && (
                  <>
                    <b className="block">Payment canceled</b>
                    You were not charged. You can unlock the design any time.
                  </>
                )}
                {payReturn.kind === 'error' && (
                  <>
                    <b className="block">We could not confirm the payment</b>
                    {payReturn.message}
                  </>
                )}
              </div>
              {payReturn.kind !== 'checking' && (
                <button type="button" aria-label="Close" className="shrink-0 opacity-60 hover:opacity-100" onClick={() => setPayReturn(null)}>
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          )}

          {/* brand colors */}
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-slate-900">Brand colors</div>
                <div className="text-xs text-slate-500">For {data.current.name} — changes show in the preview right away.</div>
              </div>
              <div className="flex gap-2">
                {colorsChanged && (
                  <Button variant="secondary" size="sm" onClick={() => setColors(saved)}>
                    <Undo2 className="h-3.5 w-3.5" /> Undo
                  </Button>
                )}
                <Button size="sm" onClick={saveColors} loading={busy === 'colors'} disabled={!colorsChanged}>
                  Save colors
                </Button>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {slots.map((s) => {
                const v = colors[s.key] || '';
                return (
                  <Field key={s.key} label={usSpelling(s.label)} hint={s.hint ? usSpelling(s.hint) : s.hint}>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={/^#[0-9a-fA-F]{6}$/.test(v) ? v : s.default}
                        onChange={(e) => setColors({ ...colors, [s.key]: e.target.value.toUpperCase() })}
                        className="h-10 w-12 shrink-0 cursor-pointer rounded border border-slate-300"
                      />
                      <Input value={v} placeholder={s.default} onChange={(e) => setColors({ ...colors, [s.key]: e.target.value })} className="font-mono uppercase" />
                      {v && v.toUpperCase() !== s.default.toUpperCase() && (
                        <button type="button" title="Back to the design's own color" className="shrink-0 text-slate-400 hover:text-slate-700" onClick={() => setColors({ ...colors, [s.key]: s.default })}>
                          <RotateCcw className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </Field>
                );
              })}
            </div>
          </div>

          {/* designs */}
          <div className="grid gap-4 sm:grid-cols-2">
            {data.catalog.map((t: any) => {
              const isTried = previewId === t.id && !t.active;
              return (
                <div
                  key={t.id}
                  className={cx(
                    'overflow-hidden rounded-xl border bg-white transition',
                    t.active ? 'border-blue-600 ring-2 ring-blue-600/25' : isTried ? 'border-amber-400 ring-2 ring-amber-400/30' : 'border-slate-200',
                  )}
                >
                  <button type="button" onClick={() => setPreviewId(t.active ? '' : t.id)} className="relative block aspect-[16/10] w-full bg-slate-100 text-left" title="Show in the preview">
                    <DesignPicture src={t.previewUrl ? mediaUrl(t.previewUrl) : ''} alt={t.name} live={siteUrl(tenant, `index.html?pa_live=1&pa_theme_preview=${encodeURIComponent(t.id)}`)} />
                    {t.active && (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-blue-700 px-2 py-0.5 text-[11px] font-bold text-white">
                        <Check className="h-3 w-3" /> Your design
                      </span>
                    )}
                    {isTried && <span className="absolute left-2 top-2 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-bold text-amber-950">In the preview</span>}
                    {t.access.paid && !t.access.unlocked && !t.active && (
                      <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-slate-900/80 px-2 py-0.5 text-[11px] font-bold text-white">
                        <Lock className="h-3 w-3" /> {t.access.label}
                      </span>
                    )}
                    {t.access.paid && t.access.unlocked && (
                      <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">
                        <BadgeCheck className="h-3 w-3" /> Unlocked · Owned
                      </span>
                    )}
                  </button>
                  <div className="p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-heading text-sm font-bold text-slate-900">{t.name}</h3>
                      {t.custom ? (
                        <Badge color="green">
                          <Sparkles className="h-3 w-3" /> Made for you
                        </Badge>
                      ) : (
                        <Badge>{t.style}</Badge>
                      )}
                    </div>
                    <p className="mt-1 line-clamp-2 min-h-[32px] text-xs text-slate-500">{usSpelling(t.description)}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {!t.active && (
                        <Button variant="secondary" size="sm" onClick={() => setPreviewId(t.id)} disabled={isTried}>
                          <Eye className="h-3.5 w-3.5" /> {isTried ? 'Showing' : 'Preview'}
                        </Button>
                      )}
                      {!t.active &&
                        (t.access.allowed ? (
                          <Button size="sm" onClick={() => activate(t.id)} loading={busy === t.id}>
                            Use this design
                          </Button>
                        ) : waiting(t) ? (
                          <Badge color="amber">{waiting(t)}</Badge>
                        ) : (
                          unlockButton(t)
                        ))}
                    </div>
                    {!t.active && !t.access.allowed && t.access.zelle?.status === 'REJECTED' && (
                      <p className="mt-2 text-xs text-amber-800">Your Zelle payment was not confirmed: {t.access.zelle.reason}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* ---------------- live preview ---------------- */}
      <LivePreview
        ref={preview}
        className="hidden min-h-[600px] lg:flex"
        src={previewSrc}
        openUrl={showingCurrent ? siteUrl(tenant) : siteUrl(tenant, `index.html?pa_theme_preview=${encodeURIComponent(previewId)}`)}
        title={showingCurrent ? `Your website · ${data.current.name}` : `Trying ${tried?.name || previewId}`}
        onReady={() => {
          const c = Object.keys(colors).length ? colors : (data?.colors?.values || {});
          if (showingCurrent) preview.current?.send({ pa: 'colors', colors: withDefaults(c, slots) });
        }}
        banner={
          !showingCurrent && tried ? (
            <div className="flex items-center justify-between gap-3 bg-amber-50 px-4 py-2 text-sm text-amber-900">
              <span>
                Previewing <b>{tried.name}</b> with your own details — your website does not change until you choose it.
              </span>
              <span className="flex shrink-0 gap-2">
                <Button size="sm" variant="secondary" onClick={() => setPreviewId('')}>
                  Back to my design
                </Button>
                {tried.access.allowed ? (
                  <Button size="sm" onClick={() => activate(tried.id)} loading={busy === tried.id}>
                    Use this design
                  </Button>
                ) : (
                  !waiting(tried) && unlockButton(tried)
                )}
              </span>
            </div>
          ) : null
        }
      />

      {request && (
        <PayDesignModal
          key={request.id}
          theme={data.catalog.find((t: any) => t.id === request.id) || request}
          payments={data.payments}
          instructions={data.paymentInstructions}
          testMode={testMode}
          onClose={() => setRequest(null)}
          onRedirect={payOnPage}
          onPaid={paid}
          onChanged={reload}
        />
      )}
    </div>
  );
}

/** Colors to show: what is typed; empty / unfinished values ('') fall back to the design's own colors. */
function withDefaults(colors: Record<string, string>, slots: Slot[]) {
  const out: Record<string, string> = {};
  for (const s of slots) {
    const v = colors[s.key] || '';
    out[s.key] = /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(v) ? v : '';
  }
  return out;
}
