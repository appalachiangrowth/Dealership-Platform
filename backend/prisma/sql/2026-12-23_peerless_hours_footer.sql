-- Peerless Auto Sales only (content, not structure): opening time 9 AM -> 10 AM, and the footer links of places that are
-- not served (Richmond, Blacksburg, Lynchburg) removed. The closing times, all other links and every other dealership
-- stay as they are. Safe to run more than once. It shows the result at the end.
BEGIN;

UPDATE "TenantSettings"
SET "hoursWeek"    = replace(replace("hoursWeek",    '9:00 AM', '10:00 AM'), '9 AM', '10 AM'),
    "hoursWeekend" = replace(replace("hoursWeekend", '9:00 AM', '10:00 AM'), '9 AM', '10 AM'),
    "hoursShort"   = replace(replace("hoursShort",   '9:00 AM', '10:00 AM'), '9 AM', '10 AM'),
    "hours"        = replace("hours"::text, '"09:00"', '"10:00"')::jsonb
WHERE "tenantId" = 'peerless-auto-sales'
  AND ("hoursWeek" ~ '(^|[^0-9])9(:00)? AM' OR "hoursWeekend" ~ '(^|[^0-9])9(:00)? AM' OR "hoursShort" ~ '(^|[^0-9])9(:00)? AM' OR "hours"::text LIKE '%"09:00"%');

UPDATE "SiteFooter" f
SET "columns" = (
  SELECT jsonb_agg(
    CASE WHEN jsonb_typeof(c.col -> 'links') = 'array' THEN jsonb_set(c.col, '{links}', COALESCE((
      SELECT jsonb_agg(l.link ORDER BY l.i)
      FROM jsonb_array_elements(c.col -> 'links') WITH ORDINALITY AS l(link, i)
      WHERE COALESCE(l.link ->> 'slug', '') || ' ' || COALESCE(l.link ->> 'url', '') || ' ' || COALESCE(l.link ->> 'label', '') !~* '(richmond|blacksburg|lynchburg)'
    ), '[]'::jsonb)) ELSE c.col END ORDER BY c.n)
  FROM jsonb_array_elements(f."columns"::jsonb) WITH ORDINALITY AS c(col, n)
)
WHERE f."tenantId" = 'peerless-auto-sales' AND f."columns"::text ~* '(richmond|blacksburg|lynchburg)';

COMMIT;

SELECT "hoursWeek", "hoursWeekend" FROM "TenantSettings" WHERE "tenantId" = 'peerless-auto-sales';
SELECT c ->> 'heading' AS "footer column", string_agg(l ->> 'label', ', ') AS "links"
FROM "SiteFooter" f, jsonb_array_elements(f."columns"::jsonb) c, jsonb_array_elements(c -> 'links') l
WHERE f."tenantId" = 'peerless-auto-sales' GROUP BY 1;
