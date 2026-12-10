-- Leads: trade-in photos the customer attached on the website (POST /public/leads/upload → Lead.photos).
-- Same change `npx prisma db push` makes from schema.prisma (additive only, no data is touched).
-- Safe to run more than once. RUN THIS (or db push) BEFORE restarting the backend with the new build:
-- the new Prisma client reads Lead.photos on every inquiry query.

ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "photos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
