-- Platform Admin Teams & Permissions (2026-12-04)
-- Safe to run more than once. Run it before (or instead of) `npx prisma db push`, then `npx prisma generate`.
--
-- Every existing Platform Admin login becomes SUPER_ADMIN with full access, so nobody loses access on deploy.

ALTER TABLE "PlatformOwner" ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'SUPER_ADMIN';
ALTER TABLE "PlatformOwner" ADD COLUMN IF NOT EXISTS "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- belt and braces: any empty / unknown role value counts as SUPER_ADMIN (only the app ever writes MEMBER)
UPDATE "PlatformOwner" SET "role" = 'SUPER_ADMIN' WHERE "role" IS NULL OR "role" NOT IN ('SUPER_ADMIN', 'MEMBER');
