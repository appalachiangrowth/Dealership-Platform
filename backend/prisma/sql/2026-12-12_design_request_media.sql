-- Design & colours › "Add Pages" / "Build Your Own Theme": color text, attached images and a recorded voice note.
-- Safe to run more than once (same result as `npx prisma db push`).
ALTER TABLE "DesignRequest" ADD COLUMN IF NOT EXISTS "colorText" TEXT NOT NULL DEFAULT '';
ALTER TABLE "DesignRequest" ADD COLUMN IF NOT EXISTS "images" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "DesignRequest" ADD COLUMN IF NOT EXISTS "voiceNoteUrl" TEXT NOT NULL DEFAULT '';
