-- Walkaround video music: "shuffle" rotates several tracks per dealership (Platform Admin > Dealership > Settings).
-- Needs 2026-12-23_walkaround_music.sql. Safe to run more than once; every dealership keeps its present setting.
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "walkaroundMusicPool" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "walkaroundMusicQueue" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "walkaroundMusicLastId" TEXT NOT NULL DEFAULT '';
