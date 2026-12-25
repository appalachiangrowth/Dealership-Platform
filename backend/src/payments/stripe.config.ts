import Stripe from 'stripe';
import { normDomain } from '../common/util.js';

/**
 * Stripe settings, read from the backend's .env only (never sent to a browser, never logged):
 *   STRIPE_SECRET_KEY      sk_test_… (Sandbox) or sk_live_… (Live); a restricted key rk_test_… / rk_live_… also works
 *   STRIPE_WEBHOOK_SECRET  whsec_… of the webhook endpoint (Dashboard › Developers › Webhooks, or `stripe listen`)
 *   FRONTEND_URL           the main dealer portal, where a dealer returns after paying, e.g. https://portal.example.com
 *                          One address is enough: a portal on the dealership's own website domain is found by itself
 *                          (portalBaseFor). Several addresses, comma-separated, also work.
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

/** where the request came from (browser headers), used only to choose between addresses we already know */
export type RequestFrom = { origin?: string; referer?: string };

const parsed = (s: string | undefined): URL | null => {
  try {
    return s ? new URL(s) : null;
  } catch {
    return null;
  }
};

/**
 * The portal the dealer returns to after paying:
 *   1. the FRONTEND_URL entry on the same origin as the portal the request came from
 *   2. the dealership's own portal, when the request came from one of ITS domains (Platform Admin › domains), over https
 *   3. the first FRONTEND_URL entry
 * The headers only pick among these known addresses: any other site gets 3, so it is never an open redirect.
 */
export function portalBaseFor(from: RequestFrom, domains: { domain: string }[] = []): string | null {
  const bases = portalBases();
  if (!bases.length) return null;
  const referer = parsed(from.referer);
  const o = parsed(from.origin) || referer;
  if (!o) return bases[0];
  const hit = bases.find((b) => new URL(b).origin === o.origin);
  if (hit) return hit;
  if (o.protocol === 'https:' && !o.port && domains.some((d) => normDomain(d.domain) === normDomain(o.hostname))) {
    // the page's address shows the path the portal runs under; without it: /admin (the domain itself is the website)
    const path = referer?.origin === o.origin ? /^((?:\/[A-Za-z0-9_-]+)*?)\/dealer(?:\/|$)/.exec(referer.pathname) : null;
    return `${o.origin}${path ? path[1] : '/admin'}`;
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
