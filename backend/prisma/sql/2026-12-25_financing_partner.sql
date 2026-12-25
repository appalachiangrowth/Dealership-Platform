-- Outside financing company per dealership (Platform Admin > dealership > Settings > Financing company).
-- Adds one optional column (empty = the website keeps its built-in financing) and fills it for Peerless Auto Sales only.
-- Safe to run more than once: a value that was already saved for Peerless is not overwritten.
BEGIN;

ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "financingPartner" JSONB;

UPDATE "Tenant"
SET "financingPartner" = jsonb_build_object(
  'name', 'Mariner Finance',
  'applyUrl', 'https://darp.marinerfinance.com/Home/Default/d17221b1025',
  'documentEmails', jsonb_build_array('5011@marinerfinance.com', 'DARPservices@marinerfinance.com'),
  'documents', 'paystubs and purchase orders',
  'phone', '540-682-5720',
  'disclosure', E'\u2139\uFE0F Disclosure: We do not provide in-house financing. The third-party financing company listed above is provided as a convenience only. You are under no obligation to use this lender and are welcome to obtain financing through your preferred bank, credit union, or other lending institution.\n\nNote: Clicking this link will redirect you to Mariner Finance''s website.'
)
WHERE "id" = 'peerless-auto-sales' AND "financingPartner" IS NULL;

COMMIT;

SELECT "id", "name", COALESCE("financingPartner" ->> 'name', '(built-in financing)') AS "financing" FROM "Tenant" ORDER BY "name";
