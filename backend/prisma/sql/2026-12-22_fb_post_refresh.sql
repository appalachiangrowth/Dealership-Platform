-- FB Poster: manual 4-5 day post refresh (Delete / Report on posts that are 4+ days old).
-- Safe to run more than once; existing listings are kept and start as ACTIVE.
--
-- Reused, not added: "publishedAt" is the posted date and "checkedAt" the last-checked date. The existing "status"
-- (none / queued / published / in_review ...) is Facebook's side and drives the queue and the publish guards, so the
-- ACTIVE / REPORTED / DELETED mark has its own column, "postStatus".
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "postStatus" TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "reportedAt" TIMESTAMP(3);
ALTER TABLE "FbListing" ADD COLUMN IF NOT EXISTS "reportReason" TEXT;
CREATE INDEX IF NOT EXISTS "FbListing_tenantId_postStatus_publishedAt_idx" ON "FbListing"("tenantId", "postStatus", "publishedAt");
