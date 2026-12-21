-- Vendor bills in another currency: what the invoice says in that currency, and the rate to dollars (estimated until paid). The books stay in USD.
ALTER TABLE "bill_lines" ADD COLUMN "foreign_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "currency" text DEFAULT 'USD' NOT NULL;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "foreign_total" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "rate" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_currency" CHECK ("bills"."currency" ~ '^[A-Z]{3}$' and ("bills"."currency" = 'USD') = ("bills"."foreign_total" is null) and ("bills"."foreign_total" is null or ("bills"."foreign_total" > 0 and "bills"."rate" > 0)));