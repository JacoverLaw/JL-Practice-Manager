-- Matters get one plain running number (1, 2, 3 ...) in place of the per-year
-- numbers and of the client-plus-matter text Clio calls a number. Existing
-- matters are renumbered oldest first. Counter row 0 holds the last number used.
UPDATE "matters" SET "number" = 'renumbering-' || "id"::text;--> statement-breakpoint
UPDATE "matters" m SET "number" = r.n::text
FROM (SELECT "id", row_number() OVER (ORDER BY "opened_on", "created_at", "id") AS n FROM "matters") r
WHERE r."id" = m."id";--> statement-breakpoint
DELETE FROM "matter_counters";--> statement-breakpoint
INSERT INTO "matter_counters" ("year", "last") SELECT 0, count(*) FROM "matters";
