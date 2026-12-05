-- Rules gain conditions beyond the description text: how the text is compared, money in or out, and an amount range.
-- A rule with blank text matched every line before, so any such rule is dropped before the new check forbids it.
DELETE FROM "bank_rules" WHERE btrim("contains") = '';--> statement-breakpoint
ALTER TABLE "bank_rules" ADD COLUMN "text_match" text DEFAULT 'contains' NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD COLUMN "direction" text DEFAULT 'any' NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD COLUMN "min_cents" integer;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD COLUMN "max_cents" integer;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD CONSTRAINT "bank_rules_text_match" CHECK ("bank_rules"."text_match" in ('contains', 'starts', 'exact'));--> statement-breakpoint
ALTER TABLE "bank_rules" ADD CONSTRAINT "bank_rules_direction" CHECK ("bank_rules"."direction" in ('any', 'in', 'out'));--> statement-breakpoint
ALTER TABLE "bank_rules" ADD CONSTRAINT "bank_rules_amounts" CHECK (("bank_rules"."min_cents" is null or "bank_rules"."min_cents" >= 0) and ("bank_rules"."max_cents" is null or "bank_rules"."max_cents" >= 0) and ("bank_rules"."min_cents" is null or "bank_rules"."max_cents" is null or "bank_rules"."min_cents" <= "bank_rules"."max_cents"));--> statement-breakpoint
ALTER TABLE "bank_rules" ADD CONSTRAINT "bank_rules_some_condition" CHECK (btrim("bank_rules"."contains") <> '' or "bank_rules"."min_cents" is not null or "bank_rules"."max_cents" is not null);