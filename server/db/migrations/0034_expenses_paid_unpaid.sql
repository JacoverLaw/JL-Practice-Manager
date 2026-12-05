ALTER TABLE "bill_payments" ALTER COLUMN "bank_account_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD COLUMN "paid_personally" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "marked_paid_on" date;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "marked_paid_from" uuid;--> statement-breakpoint
ALTER TABLE "expense_files" ADD COLUMN "bill_id" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_marked_paid_from_bank_accounts_id_fk" FOREIGN KEY ("marked_paid_from") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_files" ADD CONSTRAINT "expense_files_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_files_bill_idx" ON "expense_files" USING btree ("bill_id");--> statement-breakpoint
-- What the firm owes its owner for a firm cost paid personally.
DO $$
DECLARE c int := 2300;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE system_key = 'due_to_shareholder') THEN
    WHILE EXISTS (SELECT 1 FROM ledger_accounts WHERE code = c::text) LOOP c := c + 10; END LOOP;
    INSERT INTO ledger_accounts (code, name, type, system_key) VALUES (c::text, 'Owed to shareholder', 'liability', 'due_to_shareholder');
  END IF;
END $$;
