-- Dealer-to-dealer vehicle recommendations (dealer portal > Recommendations).
-- Additive only: one new type and one new table, no existing data is touched. Safe to run more than once.
DO $$ BEGIN
  CREATE TYPE "RecommendationStatus" AS ENUM ('PENDING', 'VIEWED', 'INTERESTED', 'DECLINED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "VehicleRecommendation" (
    "id" TEXT NOT NULL,
    "fromDealerId" TEXT NOT NULL,
    "toDealerId" TEXT NOT NULL,
    "vehicleId" TEXT,
    "vehicleTitle" TEXT NOT NULL DEFAULT '',
    "message" TEXT NOT NULL DEFAULT '',
    "status" "RecommendationStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "viewedAt" TIMESTAMP(3),
    CONSTRAINT "VehicleRecommendation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "VehicleRecommendation_toDealerId_status_idx" ON "VehicleRecommendation"("toDealerId", "status");
CREATE INDEX IF NOT EXISTS "VehicleRecommendation_toDealerId_createdAt_idx" ON "VehicleRecommendation"("toDealerId", "createdAt");
CREATE INDEX IF NOT EXISTS "VehicleRecommendation_fromDealerId_createdAt_idx" ON "VehicleRecommendation"("fromDealerId", "createdAt");
CREATE INDEX IF NOT EXISTS "VehicleRecommendation_vehicleId_idx" ON "VehicleRecommendation"("vehicleId");

DO $$ BEGIN
  ALTER TABLE "VehicleRecommendation" ADD CONSTRAINT "VehicleRecommendation_fromDealerId_fkey" FOREIGN KEY ("fromDealerId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "VehicleRecommendation" ADD CONSTRAINT "VehicleRecommendation_toDealerId_fkey" FOREIGN KEY ("toDealerId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "VehicleRecommendation" ADD CONSTRAINT "VehicleRecommendation_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
