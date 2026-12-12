import { BadRequestException, Controller, Headers, HttpCode, Logger, Post, Req } from '@nestjs/common';
import type Stripe from 'stripe';
import { Public } from '../common/decorators.js';
import { stripeClient, stripeMode, stripeWebhookSecret } from './stripe.config.js';
import { ThemeCheckoutService } from './theme-checkout.service.js';

/** the path main.ts gives the raw (unparsed) body to — Stripe signs the exact bytes it sends */
export const STRIPE_WEBHOOK_PATH = '/payments/stripe/webhook';

/**
 * Stripe → server notifications (Dashboard › Developers › Webhooks, or `stripe listen --forward-to …`).
 * Public (Stripe has no login), so nothing is trusted before the signature check: the raw body + Stripe-Signature
 * header are verified with STRIPE_WEBHOOK_SECRET by stripe.webhooks.constructEvent(); a missing or wrong signature is
 * answered 400 and nothing is read from the body. Answers 200 for processed, repeated and ignored events; an error
 * while unlocking answers 500 so Stripe delivers the event again.
 */
@Controller('payments/stripe')
export class StripeWebhookController {
  private readonly log = new Logger('StripeWebhook');

  constructor(private readonly checkout: ThemeCheckoutService) {}

  @Public()
  @Post('webhook')
  @HttpCode(200)
  async webhook(@Req() req: { body?: unknown }, @Headers('stripe-signature') signature: string | undefined) {
    const secret = stripeWebhookSecret();
    const raw = req.body;
    if (!secret || !stripeMode()) {
      this.log.error('webhook received but STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET are not set');
      throw new BadRequestException('Webhook not configured');
    }
    if (!signature) throw new BadRequestException('Missing Stripe-Signature header');
    if (!Buffer.isBuffer(raw) || !raw.length) {
      // the raw-body parser was not used for this request (wrong path / content type): never verify parsed JSON
      this.log.error('webhook body is not the raw request body — check the raw parser in main.ts');
      throw new BadRequestException('Invalid payload');
    }
    let event: Stripe.Event;
    try {
      event = stripeClient().webhooks.constructEvent(raw, signature, secret);
    } catch (e) {
      this.log.warn(`rejected webhook: ${String((e as Error).message || e).slice(0, 200)}`);
      throw new BadRequestException('Invalid signature');
    }
    const result = await this.checkout.handleEvent(event);
    if (result !== 'ignored') this.log.log(`${event.type} ${event.id}: ${result}`);
    return { received: true };
  }
}
