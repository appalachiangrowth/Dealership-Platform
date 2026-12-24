/**
 * Stripe in the dealer portal (paid designs only). The portal never holds a secret: paid designs are bought on the
 * Stripe-hosted Checkout page, whose address the backend creates. NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is optional and
 * only tells Sandbox from Live here; a secret key put there by mistake is never used.
 */
const pk = (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '').trim();

if (/^(sk|rk)_/.test(pk) && typeof window !== 'undefined') {
  console.error('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY holds a Stripe SECRET key. Remove it, rebuild, and roll the key in the Stripe Dashboard.');
}

/** 'test' (pk_test_…), 'live' (pk_live_…) or '' (not set / not a publishable key) */
export const publishableMode: 'test' | 'live' | '' = /^pk_test_/.test(pk) ? 'test' : /^pk_live_/.test(pk) ? 'live' : '';

/** only Stripe's own Checkout pages are opened (defense in depth: the backend creates the address) */
export function isStripeCheckoutUrl(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && (x.hostname === 'checkout.stripe.com' || x.hostname.endsWith('.stripe.com'));
  } catch {
    return false;
  }
}

/** only Square's own payment pages are opened */
export function isSquareCheckoutUrl(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && ['square.link', 'squareup.com', 'squareupsandbox.com'].some((d) => x.hostname === d || x.hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}
