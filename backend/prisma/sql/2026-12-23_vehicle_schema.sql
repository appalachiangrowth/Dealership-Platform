-- Vehicle Schema (JSON-LD) overrides per vehicle (Platform Admin > SEO & URLs > Vehicle Schema).
-- Safe to run more than once; "" = the schema is fully automatic, so nothing changes for existing vehicles.
ALTER TABLE "SeoVehicle" ADD COLUMN IF NOT EXISTS "schemaOverride" TEXT NOT NULL DEFAULT '';
