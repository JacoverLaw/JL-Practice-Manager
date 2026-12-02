CREATE TABLE "vendor_payment_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" uuid NOT NULL,
	"provider" text DEFAULT 'bill' NOT NULL,
	"external_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"fee_cents" integer DEFAULT 0 NOT NULL,
	"method" text NOT NULL,
	"process_on" date NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"provider_status" text,
	"problem" text,
	"bill_payment_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	CONSTRAINT "vendor_payment_orders_external_id_unique" UNIQUE("external_id"),
	CONSTRAINT "vendor_payment_orders_amount_positive" CHECK ("vendor_payment_orders"."amount_cents" > 0),
	CONSTRAINT "vendor_payment_orders_status" CHECK ("vendor_payment_orders"."status" in ('scheduled', 'processing', 'paid', 'failed', 'canceled'))
);
--> statement-breakpoint
ALTER TABLE "bill_payments" ADD COLUMN "method" text;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD COLUMN "fee_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "bill_external_id" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "bill_vendor_id" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "bill_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "vendor_payment_orders" ADD CONSTRAINT "vendor_payment_orders_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_payment_orders" ADD CONSTRAINT "vendor_payment_orders_bill_payment_id_bill_payments_id_fk" FOREIGN KEY ("bill_payment_id") REFERENCES "public"."bill_payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_payment_orders" ADD CONSTRAINT "vendor_payment_orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vendor_payment_orders_bill_idx" ON "vendor_payment_orders" USING btree ("bill_id");--> statement-breakpoint
CREATE INDEX "vendor_payment_orders_status_idx" ON "vendor_payment_orders" USING btree ("status");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_bill_payment_id_bill_payments_id_fk" FOREIGN KEY ("bill_payment_id") REFERENCES "public"."bill_payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_fee_sane" CHECK ("bill_payments"."fee_cents" >= 0);