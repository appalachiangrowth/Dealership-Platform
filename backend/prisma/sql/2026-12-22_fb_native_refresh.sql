-- FB Poster: refresh through Facebook's own buttons (Renew / Renew Again / Delete & Relist / Relist).
-- Safe to run more than once; existing rows are kept. Nothing is refreshable until the first check has run.
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "refreshEligible" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "refreshActionType" TEXT;
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "lastRefreshCheckedAt" TIMESTAMP(3);
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "lastRefreshedAt" TIMESTAMP(3);
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "fbIssue" TEXT NOT NULL DEFAULT '';
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "fbIssueText" TEXT NOT NULL DEFAULT '';
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "refreshError" TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "FbListing_tenantId_refreshEligible_idx" ON "FbListing"("tenantId", "refreshEligible");

ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "nextRefreshScanAt" TIMESTAMP(3);
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "lastRefreshScanAt" TIMESTAMP(3);
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "manualRefreshScanAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "FbAccount_nextRefreshScanAt_idx" ON "FbAccount"("nextRefreshScanAt");
