import { Module } from '@nestjs/common';
import { ThemeCheckoutController } from './theme-checkout.controller.js';
import { StripeWebhookController } from './stripe-webhook.controller.js';
import { ProviderWebhooksController } from './provider-webhooks.controller.js';
import { ThemePaymentsAdminController } from './theme-payments-admin.controller.js';
import { PaymentRecordsController } from './payment-records.controller.js';
import { PaymentRecordsService } from './payment-records.service.js';
import { ThemeCheckoutService } from './theme-checkout.service.js';
import { ThemePaymentsService } from './theme-payments.service.js';
import { PaypalService } from './paypal.service.js';
import { SquareService } from './square.service.js';
import { ZelleService } from './zelle.service.js';

/**
 * Online payment for PAID THEMES only (dealer portal › Design & colors): Stripe, PayPal, Square, and Zelle transfers
 * checked in Platform Admin. Prisma, audit, mail and tenants are global.
 */
@Module({
  controllers: [ThemeCheckoutController, StripeWebhookController, ProviderWebhooksController, ThemePaymentsAdminController, PaymentRecordsController],
  providers: [ThemeCheckoutService, ThemePaymentsService, PaypalService, SquareService, ZelleService, PaymentRecordsService],
})
export class PaymentsModule {}
