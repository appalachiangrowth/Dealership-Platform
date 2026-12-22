-- FB Poster security hardening (Dec 2026): limits per Facebook account, persisted Category B counter, resume warm-up.
-- Safe to run more than once. Run it (or `npx prisma db push`, then this file again for the partial unique index).
--
-- IMPORTANT: the partial UNIQUE index at the end cannot be described in schema.prisma, so `npx prisma db push`
-- may drop it again. Run this file once more after every `prisma db push`.

ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "lastFbUserId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "flaggedStreak" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FbAccount" ADD COLUMN IF NOT EXISTS "warmupPosts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FbPostAttempt" ADD COLUMN IF NOT EXISTS "fbUserId" TEXT NOT NULL DEFAULT '';

-- the account connected today becomes the "last" one of each login
UPDATE "FbAccount" SET "lastFbUserId" = "fbUserId" WHERE "fbUserId" <> '' AND "lastFbUserId" = '';
-- attempts made so far get the Facebook account of their login (so the rolling 24 h limit counts them per account)
UPDATE "FbPostAttempt" p SET "fbUserId" = a."fbUserId"
  FROM "FbAccount" a
 WHERE p."fbUserId" = '' AND a."tenantId" = p."tenantId" AND a."userKey" = p."userKey" AND a."fbUserId" <> '';

CREATE INDEX IF NOT EXISTS "FbAccount_fbUserId_idx" ON "FbAccount"("fbUserId");
CREATE INDEX IF NOT EXISTS "FbAccount_lastFbUserId_idx" ON "FbAccount"("lastFbUserId");
CREATE INDEX IF NOT EXISTS "FbPostAttempt_fbUserId_kind_createdAt_idx" ON "FbPostAttempt"("fbUserId", "kind", "createdAt");

-- One Facebook account (c_user) connected to only one portal login on the whole platform.
-- If the same account is connected on several logins today, only the most recently connected keeps it; the others are
-- disconnected (their dealer sees "Connect Facebook" again and gets a clear message if they try the same account).
UPDATE "FbAccount" a
   SET "fbUserId" = '', "connectedAt" = NULL
 WHERE a."fbUserId" <> ''
   AND EXISTS (
     SELECT 1 FROM "FbAccount" b
      WHERE b."fbUserId" = a."fbUserId" AND b."id" <> a."id"
        AND (COALESCE(b."connectedAt", 'epoch') > COALESCE(a."connectedAt", 'epoch')
             OR (COALESCE(b."connectedAt", 'epoch') = COALESCE(a."connectedAt", 'epoch') AND b."id" > a."id"))
   );
CREATE UNIQUE INDEX IF NOT EXISTS "FbAccount_fbUserId_uniq" ON "FbAccount"("fbUserId") WHERE "fbUserId" <> '';
