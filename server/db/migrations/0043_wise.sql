-- Paying vendors through Wise: the vendor's recipient there, and what a payment in another currency bought.
ALTER TABLE "contacts" ADD COLUMN "wise_recipient_id" text;--> statement-breakpoint
ALTER TABLE "vendor_payment_orders" ADD COLUMN "target_currency" text;--> statement-breakpoint
ALTER TABLE "vendor_payment_orders" ADD COLUMN "target_amount" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "vendor_payment_orders" ADD COLUMN "rate" numeric(18, 8);