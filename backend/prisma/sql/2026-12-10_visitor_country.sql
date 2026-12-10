-- Visitor Intelligence: visitor country (ISO code, e.g. US / CA) from the proxy's country header
-- (Cloudflare CF-IPCountry, Vercel X-Vercel-IP-Country, Nginx GeoIP2 → X-GeoIP-Country).
-- Same change `npx prisma db push` makes from schema.prisma (additive only, no data is touched).
-- Safe to run more than once. Until it runs, visits are still tracked and the country shows as "Unknown".

ALTER TABLE "VisitorActivity" ADD COLUMN IF NOT EXISTS "country" TEXT;
