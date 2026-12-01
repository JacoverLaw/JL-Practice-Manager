ALTER TABLE "bank_rules" ADD COLUMN "payee_id" uuid;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD COLUMN "payee_id" uuid;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD COLUMN "expense_id" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "vendor_1099" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD CONSTRAINT "bank_rules_payee_id_contacts_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_payee_id_contacts_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE set null ON UPDATE no action;