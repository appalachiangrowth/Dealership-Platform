-- Facebook hardening: rolling 24-hour safety limit, queue watchdog deadline, Page posts in the database queue,
-- indexed cross-dealer VIN check.
-- Same change `npx prisma db push` makes from schema.prisma (additive), plus one data fix that db push cannot do:
-- older vehicles whose VIN was saved before VINs were normalised (lower case, spaces, dashes) are normalised, so the
-- indexed cross-dealer check finds them. Safe to run more than once.

-- FbQueueJob: when a running job counts as stuck
ALTER TABLE "FbQueueJob" ADD COLUMN IF NOT EXISTS "deadlineAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "FbQueueJob_status_deadlineAt_idx" ON "FbQueueJob"("status", "deadlineAt");

-- FbPostAttempt: one row per Marketplace listing / Page post started (rolling 24-hour limit)
CREATE TABLE IF NOT EXISTS "FbPostAttempt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FbPostAttempt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FbPostAttempt_tenantId_userKey_kind_createdAt_idx" ON "FbPostAttempt"("tenantId", "userKey", "kind", "createdAt");
CREATE INDEX IF NOT EXISTS "FbPostAttempt_createdAt_idx" ON "FbPostAttempt"("createdAt");
DO $$ BEGIN
  ALTER TABLE "FbPostAttempt" ADD CONSTRAINT "FbPostAttempt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Vehicle: normalised VINs (same rule as normVin in vehicle.fields.ts: trimmed, upper case, no spaces or dashes) + index
UPDATE "Vehicle"
   SET "vin" = upper(regexp_replace(btrim("vin"), '[[:space:]-]', '', 'g'))
 WHERE "vin" <> upper(regexp_replace(btrim("vin"), '[[:space:]-]', '', 'g'));
CREATE INDEX IF NOT EXISTS "Vehicle_vin_status_idx" ON "Vehicle"("vin", "status");
