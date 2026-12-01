ALTER TABLE "invoice_lines" ADD COLUMN "clio_balancing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "clio_id" bigint;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "clio_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "from_clio" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_clio_id_unique" UNIQUE("clio_id");