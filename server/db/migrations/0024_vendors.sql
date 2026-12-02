ALTER TABLE "contacts" ADD COLUMN "is_vendor" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Anyone the firm has had a bill from, marked for a 1099, or named as who an expense was paid to is a vendor.
UPDATE "contacts" SET "is_vendor" = true
WHERE "vendor_1099"
   OR "id" IN (SELECT "vendor_id" FROM "bills")
   OR "id" IN (SELECT "vendor_id" FROM "expenses" WHERE "vendor_id" IS NOT NULL);
