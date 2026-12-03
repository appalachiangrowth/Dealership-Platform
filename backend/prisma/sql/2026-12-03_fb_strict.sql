-- Facebook: strict cross-dealer VIN block + queue / lookup indexes.
-- Run AFTER prisma/sql/2026-12-03_fb_hardening.sql (or after `npx prisma db push`). Safe to run more than once.
--
-- IMPORTANT: the partial UNIQUE index at the end cannot be described in schema.prisma, so `npx prisma db push`
-- may drop it again. Run this file once more after every `prisma db push`.

-- Vehicle: the cross-dealer VIN check looks VINs up across all dealerships
-- (replaces the (vin, status) index from the previous file)
DROP INDEX IF EXISTS "Vehicle_vin_status_idx";
CREATE INDEX IF NOT EXISTS "Vehicle_vin_idx" ON "Vehicle"("vin");

-- FbAccount: the queue worker finds ended cooldowns every few seconds
CREATE INDEX IF NOT EXISTS "FbAccount_cooldownUntil_idx" ON "FbAccount"("cooldownUntil");

-- FbListing: Facebook-flagged cars that are still locked
CREATE INDEX IF NOT EXISTS "FbListing_tenantId_retryAfter_idx" ON "FbListing"("tenantId", "retryAfter");

-- FbQueueJob: "already in the queue?" and the portal's queue view
CREATE INDEX IF NOT EXISTS "FbQueueJob_tenantId_vehicleId_status_idx" ON "FbQueueJob"("tenantId", "vehicleId", "status");
CREATE INDEX IF NOT EXISTS "FbQueueJob_tenantId_userKey_createdAt_idx" ON "FbQueueJob"("tenantId", "userKey", "createdAt");

-- FbQueueJob: never two open jobs for the same vehicle (two clicks / two tabs at the same moment).
-- Older duplicates (if any) are closed first, keeping the newest open job per vehicle, so the index can be built.
UPDATE "FbQueueJob" j
   SET "status" = 'CANCELLED', "error" = 'Duplicate job closed when the unique queue index was added.', "finishedAt" = NOW()
 WHERE j."status" IN ('PENDING', 'PROCESSING')
   AND EXISTS (
     SELECT 1 FROM "FbQueueJob" k
      WHERE k."tenantId" = j."tenantId" AND k."vehicleId" = j."vehicleId"
        AND k."status" IN ('PENDING', 'PROCESSING')
        AND (k."createdAt" > j."createdAt" OR (k."createdAt" = j."createdAt" AND k."id" > j."id"))
   );
CREATE UNIQUE INDEX IF NOT EXISTS "FbQueueJob_open_vehicle_uniq"
    ON "FbQueueJob"("tenantId", "vehicleId")
 WHERE "status" IN ('PENDING', 'PROCESSING');
