-- One payment for several bills: their payments share a group so the one bank line finds them all, and one BILL or Wise payment can have an order for each bill it pays.
ALTER TABLE "vendor_payment_orders" DROP CONSTRAINT "vendor_payment_orders_external_id_unique";--> statement-breakpoint
ALTER TABLE "bill_payments" ADD COLUMN "payment_group" uuid;--> statement-breakpoint
ALTER TABLE "vendor_payment_orders" ADD COLUMN "payment_group" uuid;--> statement-breakpoint
CREATE INDEX "bill_payments_group_idx" ON "bill_payments" USING btree ("payment_group");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_payment_orders_external_bill_uq" ON "vendor_payment_orders" USING btree ("external_id","bill_id");