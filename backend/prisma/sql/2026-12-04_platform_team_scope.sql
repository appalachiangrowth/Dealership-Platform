-- Platform Admin Teams & Permissions, part 2 (2026-12-04): renamed modules + dealership-scoped team members.
-- Safe to run more than once. Run it AFTER 2026-12-04_platform_team.sql (or after `npx prisma db push`),
-- then `npx prisma generate`.
--
-- Nothing changes for existing logins: every account keeps access to ALL dealerships, Super Admins always.

-- 1. dealership scope
ALTER TABLE "PlatformOwner" ADD COLUMN IF NOT EXISTS "dealerAccessMode" TEXT NOT NULL DEFAULT 'ALL';
ALTER TABLE "PlatformOwner" ADD COLUMN IF NOT EXISTS "allowedTenantIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
UPDATE "PlatformOwner" SET "dealerAccessMode" = 'ALL'
 WHERE "dealerAccessMode" IS NULL OR "dealerAccessMode" NOT IN ('ALL', 'SELECTED') OR "role" = 'SUPER_ADMIN';
UPDATE "PlatformOwner" SET "allowedTenantIds" = ARRAY[]::TEXT[] WHERE "role" = 'SUPER_ADMIN' AND cardinality("allowedTenantIds") > 0;

-- 2. module keys renamed (the app also reads the old keys, so this only tidies the stored values)
--    pages_seo    -> pages_content + seo_urls
--    themes_feeds -> themes_feeds_integrations
UPDATE "PlatformOwner"
   SET "permissions" = ARRAY(
         SELECT DISTINCT k FROM unnest(
           array_remove("permissions", 'pages_seo') || ARRAY['pages_content', 'seo_urls']
         ) AS k)
 WHERE 'pages_seo' = ANY("permissions");
UPDATE "PlatformOwner"
   SET "permissions" = ARRAY(
         SELECT DISTINCT k FROM unnest(
           array_remove("permissions", 'themes_feeds') || ARRAY['themes_feeds_integrations']
         ) AS k)
 WHERE 'themes_feeds' = ANY("permissions");
