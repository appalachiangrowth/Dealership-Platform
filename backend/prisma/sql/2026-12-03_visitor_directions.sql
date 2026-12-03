-- Visitor Intelligence: "Get Directions" clicks (event type GET_DIRECTIONS) can carry the map app + destination.
-- Same change `npx prisma db push` makes from schema.prisma (additive only, no data is touched).
-- Safe to run more than once. Use this file only where db push can't run (e.g. by hand in pgAdmin / psql).
-- Until it runs, GET_DIRECTIONS events are still stored and shown, just without the destination.

ALTER TABLE "VisitorActivity" ADD COLUMN IF NOT EXISTS "detail" TEXT;
