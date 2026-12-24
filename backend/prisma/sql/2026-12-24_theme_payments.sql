-- Paid themes: PayPal, Square and Zelle next to Stripe (dealer portal > Design & colors).
-- Additive only: existing Stripe purchases keep all their data (provider = 'stripe'). Safe to run more than once.
ALTER TABLE "ThemePurchase" ALTER COLUMN "stripeSessionId" DROP NOT NULL;
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'stripe';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "externalOrderId" TEXT;
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "externalPaymentId" TEXT;
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "externalLinkId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "checkoutUrl" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "reference" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "payerNote" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "proofFile" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "reviewNote" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ThemePurchase" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "ThemePurchase_provider_externalOrderId_key" ON "ThemePurchase"("provider", "externalOrderId");
CREATE INDEX IF NOT EXISTS "ThemePurchase_provider_status_createdAt_idx" ON "ThemePurchase"("provider", "status", "createdAt");
-- one Zelle payment waiting for a check per dealership and design (a double click cannot create two)
CREATE UNIQUE INDEX IF NOT EXISTS "ThemePurchase_zelle_pending_key" ON "ThemePurchase"("tenantId", "themeId") WHERE "provider" = 'zelle' AND "status" = 'PENDING';

-- every PayPal / Square webhook event is handled once
CREATE TABLE IF NOT EXISTS "PaymentWebhookEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "objectId" TEXT NOT NULL DEFAULT '',
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PaymentWebhookEvent_objectId_idx" ON "PaymentWebhookEvent"("objectId");
