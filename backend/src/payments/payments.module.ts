import { Module } from '@nestjs/common';
import { ThemeCheckoutController } from './theme-checkout.controller.js';
import { StripeWebhookController } from './stripe-webhook.controller.js';
import { ThemeCheckoutService } from './theme-checkout.service.js';

/** Stripe: online payment for PAID THEMES only (dealer portal › Design & colors). Prisma, audit and tenants are global. */
@Module({ controllers: [ThemeCheckoutController, StripeWebhookController], providers: [ThemeCheckoutService] })
export class PaymentsModule {}
