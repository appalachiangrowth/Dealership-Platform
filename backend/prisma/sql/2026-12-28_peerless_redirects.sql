-- Peerless Auto Sales only: the default design addresses go to their own page in ONE step (301, no www).
-- Adds or updates 7 rules of Platform Admin > SEO & URLs > URL Redirects. Deletes nothing, touches no page and no
-- other dealership. Safe to run again. Prints the rules before and after.
BEGIN;

CREATE TEMP TABLE wanted (key text PRIMARY KEY, dest text NOT NULL) ON COMMIT DROP;
INSERT INTO wanted (key, dest) VALUES
  ('used-trucks',      '/used-trucks-for-sale'),
  ('used-suvs',        '/used-suvs-for-sale'),
  ('used-sedans',      '/used-sedans-for-sale'),
  ('used-trucks.html', '/used-trucks-for-sale'),
  ('used-suvs.html',   '/used-suvs-for-sale'),
  ('used-sedans.html', '/used-sedans-for-sale'),
  ('used-wagons.html', '/used-wagons-for-sale');

-- stops without changing anything when the dealership is missing or one of the 4 ranking pages is itself redirected
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Tenant" WHERE id = 'peerless-auto-sales') THEN
    RAISE EXCEPTION 'Dealership peerless-auto-sales not found: nothing was changed';
  END IF;
  IF EXISTS (SELECT 1 FROM "SeoRedirect" r JOIN wanted w ON r."fromPath" = '@m' || w.dest
              WHERE r."tenantId" = 'peerless-auto-sales' AND r."isActive") THEN
    RAISE EXCEPTION 'One of the -for-sale pages has a redirect of its own: nothing was changed';
  END IF;
END $$;

\echo '--- BEFORE'
SELECT "sourcePath", "destinationUrl", "statusCode", "isActive" FROM "SeoRedirect"
 WHERE "tenantId" = 'peerless-auto-sales' AND manual AND "sourcePath" ~ '(truck|suv|sedan|wagon)' ORDER BY 1;

INSERT INTO "SeoRedirect" (id, "tenantId", "fromPath", target, manual, "sourcePath", "destinationUrl", "statusCode", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, 'peerless-auto-sales', '@m/' || key, '', TRUE, '/' || key, dest, 301, TRUE,
       now() AT TIME ZONE 'utc', now() AT TIME ZONE 'utc'
  FROM wanted
ON CONFLICT ("tenantId", "fromPath") DO UPDATE
   SET "destinationUrl" = EXCLUDED."destinationUrl", "statusCode" = 301, "isActive" = TRUE, "updatedAt" = EXCLUDED."updatedAt";

\echo '--- AFTER'
SELECT "sourcePath", "destinationUrl", "statusCode", "isActive" FROM "SeoRedirect"
 WHERE "tenantId" = 'peerless-auto-sales' AND manual AND "sourcePath" ~ '(truck|suv|sedan|wagon)' ORDER BY 1;

COMMIT;
