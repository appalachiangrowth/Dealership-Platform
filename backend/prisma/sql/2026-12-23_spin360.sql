-- 360° exterior viewer: a walkaround video becomes 24-36 WebP frames (only the folder and the count are stored).
-- Safe to run more than once; existing vehicles are kept (no 360° view).
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "spin360Status" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "spin360FrameCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "spin360Path" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "spin360Error" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "spin360UpdatedAt" TIMESTAMP(3);
