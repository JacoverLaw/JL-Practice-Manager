CREATE TABLE "payment_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"provider" text DEFAULT 'confido' NOT NULL,
	"external_id" text NOT NULL,
	"url" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"problem" text,
	"checked_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_links_external_id_unique" UNIQUE("external_id"),
	CONSTRAINT "payment_links_status" CHECK ("payment_links"."status" in ('open', 'paid', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "confido_client_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "online_transaction_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "online_deposit_id" text;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_links_invoice_idx" ON "payment_links" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_links_one_open" ON "payment_links" USING btree ("invoice_id") WHERE "payment_links"."status" = 'open';--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_online_transaction_id_unique" UNIQUE("online_transaction_id");--> statement-breakpoint
ALTER TABLE "ledger_accounts" DISABLE TRIGGER "ledger_accounts_guard";--> statement-breakpoint
UPDATE "ledger_accounts" SET "system_key" = 'merchant_fees' WHERE "code" = '6050' AND "system_key" IS NULL;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ENABLE TRIGGER "ledger_accounts_guard";
