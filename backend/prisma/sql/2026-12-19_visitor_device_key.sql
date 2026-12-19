-- Visitor Intelligence: cross-dealer recognition in Platform Admin (activity.identity.ts).
-- Safe to run more than once; existing visitor history is untouched (older rows simply have no device key).
ALTER TABLE "VisitorActivity" ADD COLUMN IF NOT EXISTS "deviceKey" TEXT;
CREATE INDEX IF NOT EXISTS "VisitorActivity_deviceKey_createdAt_idx" ON "VisitorActivity" ("deviceKey", "createdAt");
-- Matching e-mail / phone across dealerships
CREATE INDEX IF NOT EXISTS "Lead_email_lower_idx" ON "Lead" (LOWER(TRIM("email")));
