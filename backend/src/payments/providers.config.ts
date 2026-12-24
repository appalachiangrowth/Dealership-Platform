import type { Theme } from '../generated/prisma/client.js';
import { portalBases, stripeReady } from './stripe.config.js';

/**
 * PayPal, Square and Zelle settings for PAID THEMES, read from the backend's .env only (see .env.example). Secrets are
 * never stored in the database, never sent to a browser and never logged. A method that is not completely set up is off.
 */

export type PaymentMethod = 'stripe' | 'paypal' | 'square' | 'zelle';

const env = (k: string) => (process.env[k] || '').trim();
/** sandbox unless the .env says live / production; anything else (a typo) = null: the method stays off */
function modeOf(k: string): 'test' | 'live' | null {
  const v = env(k).toLowerCase();
  if (v === 'live' || v === 'production') return 'live';
  return v === '' || v === 'sandbox' || v === 'test' ? 'test' : null;
}

export function paypalConfig() {
  const mode = modeOf('PAYPAL_ENV');
  return {
    mode,
    clientId: env('PAYPAL_CLIENT_ID'),
    secret: env('PAYPAL_CLIENT_SECRET'),
    webhookId: env('PAYPAL_WEBHOOK_ID'),
    base: mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
  };
}
export function paypalReady(): boolean {
  const c = paypalConfig();
  return !!c.mode && !!c.clientId && !!c.secret && !!c.webhookId;
}

export function squareConfig() {
  const mode = modeOf('SQUARE_ENV');
  return {
    mode,
    accessToken: env('SQUARE_ACCESS_TOKEN'),
    locationId: env('SQUARE_LOCATION_ID'),
    signatureKey: env('SQUARE_WEBHOOK_SIGNATURE_KEY'),
    /** exactly the notification URL typed in the Square dashboard: it is part of the signature */
    webhookUrl: env('SQUARE_WEBHOOK_URL'),
    base: mode === 'live' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com',
  };
}
export function squareReady(): boolean {
  const c = squareConfig();
  return !!c.mode && !!c.accessToken && !!c.locationId && !!c.signatureKey && /^https?:\/\//.test(c.webhookUrl) && portalBases().length > 0;
}

export function zelleConfig() {
  return { recipient: env('ZELLE_RECIPIENT'), name: env('ZELLE_NAME'), note: env('ZELLE_NOTE') };
}
export function zelleReady(): boolean {
  const c = zelleConfig();
  return !!c.recipient && !!c.name;
}

/** the price of a design in cents, from its database row; null when it is not sold online (free, monthly, no price) */
export function onlinePrice(theme: Pick<Theme, 'paid' | 'billing' | 'price' | 'currency'>): { amountCents: number; currency: string } | null {
  if (!theme.paid || theme.billing !== 'ONE_TIME') return null;
  const amountCents = Math.round(Number(theme.price) * 100);
  const currency = String(theme.currency || 'USD').toLowerCase();
  if (!Number.isFinite(amountCents) || amountCents < 50 || !/^[a-z]{3}$/.test(currency)) return null;
  return { amountCents, currency };
}

/** currencies a method can take here: PayPal has no PKR / AED; the Square account and Zelle are US dollars */
const CURRENCY_OK: Record<Exclude<PaymentMethod, 'stripe'>, string[]> = {
  paypal: ['usd', 'cad', 'gbp', 'eur'],
  square: ['usd'],
  zelle: ['usd'],
};

/** the methods a dealer can pay this design with right now, in the order they are shown */
export function methodsFor(theme: Pick<Theme, 'paid' | 'billing' | 'price' | 'currency'>): PaymentMethod[] {
  const p = onlinePrice(theme);
  if (!p) return [];
  const out: PaymentMethod[] = [];
  if (stripeReady()) out.push('stripe');
  if (paypalReady() && CURRENCY_OK.paypal.includes(p.currency)) out.push('paypal');
  if (squareReady() && CURRENCY_OK.square.includes(p.currency)) out.push('square');
  if (zelleReady() && CURRENCY_OK.zelle.includes(p.currency)) out.push('zelle');
  return out;
}

/** what the dealer portal needs to show the methods (signed-in dealers only) — the PayPal client id is public by design */
export function publicPaymentInfo() {
  const paypal = paypalConfig();
  const z = zelleConfig();
  return {
    paypal: paypalReady() ? { clientId: paypal.clientId, mode: paypal.mode } : null,
    square: squareReady() ? { mode: squareConfig().mode } : null,
    zelle: zelleReady() ? z : null,
  };
}

/** "49.00" → 4900; null when it is not a plain amount */
export function centsOf(value: unknown): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value ?? ''));
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
}
