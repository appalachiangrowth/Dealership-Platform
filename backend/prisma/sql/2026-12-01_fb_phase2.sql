-- Phase 2: Facebook listing styles, 48 h VIN guard per dealership, persistent Marketplace queue
-- Same change `npx prisma db push` makes from schema.prisma (additive only, no data is touched).
-- Use this file only where db push can't run (e.g. applying it by hand in pgAdmin / psql).

-- Tenant: the Facebook description style the platform owner assigned (auto_rotate | template_1 … template_10)
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "fbCopyTemplate" TEXT NOT NULL DEFAULT 'auto_rotate';

-- FbAccount: the 5-minute spacing survives a restart
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "nextSlotAt" TIMESTAMP(3);

-- FbVinPost: every VIN a dealership sent to Marketplace (48 h repost guard, kept after deletes)
CREATE TABLE IF NOT EXISTS "FbVinPost" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "vin" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FbVinPost_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FbVinPost_tenantId_vin_postedAt_idx" ON "FbVinPost"("tenantId", "vin", "postedAt");
DO $$ BEGIN
  ALTER TABLE "FbVinPost" ADD CONSTRAINT "FbVinPost_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- FbQueueJob: the Marketplace queue in the database
CREATE TABLE IF NOT EXISTS "FbQueueJob" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userKey" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'publish',
    "opts" JSONB NOT NULL DEFAULT '{}',
    "name" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "FbQueueJob_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FbQueueJob_status_createdAt_idx" ON "FbQueueJob"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "FbQueueJob_tenantId_userKey_status_idx" ON "FbQueueJob"("tenantId", "userKey", "status");
DO $$ BEGIN
  ALTER TABLE "FbQueueJob" ADD CONSTRAINT "FbQueueJob_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
