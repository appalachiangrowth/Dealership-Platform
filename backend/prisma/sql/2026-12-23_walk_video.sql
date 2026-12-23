-- The walkaround video for the website, next to the 360° view (only its address, length and state are stored).
-- Run after 2026-12-23_spin360.sql. Safe to run more than once; existing vehicles are kept (no video).
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "walkVideoStatus" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "walkVideoPath" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "walkVideoPoster" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "walkVideoSeconds" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "walkVideoError" TEXT NOT NULL DEFAULT '';
