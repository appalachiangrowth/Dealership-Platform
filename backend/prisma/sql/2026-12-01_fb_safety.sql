-- Phase 1: Facebook automation safety (circuit breaker, daily caps, 48 h lock on flagged vehicles)
-- Same change `npx prisma db push` makes from schema.prisma (additive only, no data is touched).
-- Use this file only where db push can't run (e.g. applying it by hand in pgAdmin / psql).

-- FbAccount: safety pause + daily budget per Facebook login
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "cooldownUntil" TIMESTAMP(3);
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "cooldownReason" TEXT NOT NULL DEFAULT '';
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "consecutiveErrors" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "quotaDay" TEXT NOT NULL DEFAULT '';
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "mpUsedToday" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "pageUsedToday" INTEGER NOT NULL DEFAULT 0;

-- FbListing: a vehicle Facebook flagged (similar / duplicate / needs attention) is not posted again before this time
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "retryAfter" TIMESTAMP(3);
