-- Background music of walkaround videos: the track library, the bundled default track, and each dealership's choice.
-- Safe to run more than once; every existing dealership starts with "default".
CREATE TABLE IF NOT EXISTS "WalkaroundMusicTrack" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "filePath" TEXT NOT NULL,
  "seconds" INTEGER NOT NULL DEFAULT 0,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WalkaroundMusicTrack_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "walkaroundMusicMode" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "walkaroundMusicTrackId" TEXT;
DO $$ BEGIN
  ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_walkaroundMusicTrackId_fkey"
    FOREIGN KEY ("walkaroundMusicTrackId") REFERENCES "WalkaroundMusicTrack"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- the bundled default track (backend/assets/walkaround-music/default-deep-house.mp3); only while the library is empty
INSERT INTO "WalkaroundMusicTrack" ("id", "name", "filePath", "seconds", "isDefault", "createdAt")
SELECT 'default-deep-house', 'The Mountain - Deep House', 'assets/walkaround-music/default-deep-house.mp3', 144, true, now() AT TIME ZONE 'UTC'
WHERE NOT EXISTS (SELECT 1 FROM "WalkaroundMusicTrack");
