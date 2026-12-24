-- Design requests (Add Pages + Build Your Own Theme): message thread, unread state, payment quotes, two new stages.
-- Additive: no request is changed or deleted. Safe to run more than once. Run it with psql -f (NOT inside a BEGIN … COMMIT).
ALTER TYPE "DesignRequestStatus" ADD VALUE IF NOT EXISTS 'NEEDS_INFO' AFTER 'IN_REVIEW';
ALTER TYPE "DesignRequestStatus" ADD VALUE IF NOT EXISTS 'PAYMENT_ASSIGNED' AFTER 'NEEDS_INFO';

DO $$ BEGIN
  CREATE TYPE "DesignMessageSender" AS ENUM ('DEALER', 'ADMIN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "DesignMessageKind" AS ENUM ('TEXT', 'STATUS', 'QUOTE_SENT', 'QUOTE_CANCELED', 'PAYMENT_REPORTED', 'QUOTE_PAID');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "DesignQuoteStatus" AS ENUM ('DRAFT', 'SENT', 'PAID', 'CANCELED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "DesignRequest" ADD COLUMN IF NOT EXISTS "infoRequestedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "DesignRequestMessage" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "sender" "DesignMessageSender" NOT NULL,
    "kind" "DesignMessageKind" NOT NULL DEFAULT 'TEXT',
    "senderLogin" TEXT NOT NULL DEFAULT '',
    "senderName" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL DEFAULT '',
    "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "voiceNoteUrl" TEXT NOT NULL DEFAULT '',
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DesignRequestMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DesignRequestMessage_requestId_createdAt_idx" ON "DesignRequestMessage"("requestId", "createdAt");
CREATE INDEX IF NOT EXISTS "DesignRequestMessage_sender_readAt_idx" ON "DesignRequestMessage"("sender", "readAt");

CREATE TABLE IF NOT EXISTS "DesignRequestQuote" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "billing" "BillingCycle" NOT NULL DEFAULT 'ONE_TIME',
    "planLabel" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "status" "DesignQuoteStatus" NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL DEFAULT '',
    "sentAt" TIMESTAMP(3),
    "paymentReference" TEXT NOT NULL DEFAULT '',
    "paymentReportedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "paidBy" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DesignRequestQuote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DesignRequestQuote_requestId_createdAt_idx" ON "DesignRequestQuote"("requestId", "createdAt");
-- one open quote (draft or sent) per request
CREATE UNIQUE INDEX IF NOT EXISTS "DesignRequestQuote_open_key" ON "DesignRequestQuote"("requestId") WHERE "status" IN ('DRAFT', 'SENT');

DO $$ BEGIN
  ALTER TABLE "DesignRequestMessage" ADD CONSTRAINT "DesignRequestMessage_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "DesignRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "DesignRequestQuote" ADD CONSTRAINT "DesignRequestQuote_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "DesignRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- the old single "Reply from the team" becomes the first team message of the thread (already read: dealers have seen it)
INSERT INTO "DesignRequestMessage" ("id", "requestId", "sender", "senderLogin", "text", "readAt", "createdAt")
SELECT 'note-' || r."id", r."id", 'ADMIN', r."updatedBy", r."adminNotes", r."updatedAt", r."updatedAt"
FROM "DesignRequest" r
WHERE r."adminNotes" <> '' AND NOT EXISTS (SELECT 1 FROM "DesignRequestMessage" m WHERE m."requestId" = r."id")
ON CONFLICT ("id") DO NOTHING;
