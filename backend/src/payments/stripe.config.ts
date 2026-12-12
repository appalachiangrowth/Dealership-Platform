import Stripe from 'stripe';

/**
 * Stripe settings, read from the backend's .env only (never sent to a browser, never logged):
 *   STRIPE_SECRET_KEY      sk_test_… (Sandbox) or sk_live_… (Live); a restricted key rk_test_… / rk_live_… also works
 *   STRIPE_WEBHOOK_SECRET  whsec_… of the webhook endpoint (Dashboard › Developers › Webhooks, or `stripe listen`)
 *   FRONTEND_URL           the dealer portal address(es) Stripe sends the dealer back to, comma-separated when there
 *                          are several portals, e.g. https://portal.example.com,https://happymotors1.com/admin
 * Sandbox and Live are told apart by the key itself: no other switch is needed.
 */

export type StripeMode = 'test' | 'live';

const secretKey = () => (process.env.STRIPE_SECRET_KEY || '').trim();
const webhookSecret = () => (process.env.STRIPE_WEBHOOK_SECRET || '').trim();

/** 'test' for sk_test_ / rk_test_, 'live' for sk_live_ / rk_live_, null when no (valid) key is set */
export function stripeMode(key = secretKey()): StripeMode | null {
  const m = /^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/.exec(key);
  return m ? (m[1] as StripeMode) : null;
}

/** the dealer portal base addresses allowed as return addresses (from FRONTEND_URL), without a trailing slash */
export function portalBases(): string[] {
  return (process.env.FRONTEND_URL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      try {
        const u = new URL(s);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
        if (u.username || u.password || u.search || u.hash) return '';
        return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
      } catch {
        return '';
      }
    })
    .filter(Boolean);
}

/**
 * The portal Stripe returns the dealer to: the FRONTEND_URL entry on the same origin as the portal the request came
 * from (the browser's Origin header), else the first entry. The client can only ever pick one of the configured
 * addresses — never send its own — so the return address cannot be turned into an open redirect.
 */
export function portalBaseFor(origin: string | undefined): string | null {
  const bases = portalBases();
  if (!bases.length) return null;
  if (origin) {
    let o = '';
    try {
      o = new URL(origin).origin;
    } catch {
      o = '';
    }
    const hit = o && bases.find((b) => new URL(b).origin === o);
    if (hit) return hit;
  }
  return bases[0];
}

/** Online theme payment is on only when the secret key, the webhook secret and a return address are all set. */
export function stripeReady(): boolean {
  return !!stripeMode() && /^whsec_[A-Za-z0-9]+$/.test(webhookSecret()) && portalBases().length > 0;
}

export function stripeWebhookSecret(): string {
  return webhookSecret();
}

let client: Stripe | null = null;
let clientKey = '';

/** The Stripe API client (one per key; created on first use). Throws when no valid secret key is set. */
export function stripeClient(): Stripe {
  const key = secretKey();
  if (!stripeMode(key)) throw new Error('STRIPE_SECRET_KEY is missing or invalid');
  if (!client || clientKey !== key) {
    client = new Stripe(key, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'dealer-platform-themes' } });
    clientKey = key;
  }
  return client;
}
