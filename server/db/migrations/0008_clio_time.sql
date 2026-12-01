ALTER TABLE "expenses" ADD COLUMN "clio_id" bigint;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "clio_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "billed_in_clio" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "time_entries" ADD COLUMN "clio_id" bigint;--> statement-breakpoint
ALTER TABLE "time_entries" ADD COLUMN "clio_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "time_entries" ADD COLUMN "billed_in_clio" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_clio_id_unique" UNIQUE("clio_id");--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_clio_id_unique" UNIQUE("clio_id");