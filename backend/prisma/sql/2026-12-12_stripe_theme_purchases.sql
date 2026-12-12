-- Stripe Checkout for paid themes: ThemePurchase (one row per Checkout Session) + StripeWebhookEvent (each event once).
-- Same change `npx prisma db push` makes from schema.prisma (additive only, no data is touched).
-- Safe to run more than once. Use this file only where db push can't run (e.g. by hand in pgAdmin / psql).

DO $$ BEGIN
  CREATE TYPE "ThemePurchaseStatus" AS ENUM ('PENDING', 'PAID', 'EXPIRED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "ThemePurchase" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "themeId" TEXT NOT NULL,
    "stripeSessionId" TEXT NOT NULL,
    "stripePaymentIntentId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "ThemePurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "livemode" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "initiatedById" TEXT NOT NULL DEFAULT '',
    "initiatedBy" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ThemePurchase_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ThemePurchase_stripeSessionId_key" ON "ThemePurchase"("stripeSessionId");
CREATE UNIQUE INDEX IF NOT EXISTS "ThemePurchase_stripePaymentIntentId_key" ON "ThemePurchase"("stripePaymentIntentId");
CREATE INDEX IF NOT EXISTS "ThemePurchase_tenantId_themeId_status_idx" ON "ThemePurchase"("tenantId", "themeId", "status");

CREATE TABLE IF NOT EXISTS "StripeWebhookEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL DEFAULT false,
    "objectId" TEXT NOT NULL DEFAULT '',
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StripeWebhookEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "StripeWebhookEvent_objectId_idx" ON "StripeWebhookEvent"("objectId");
