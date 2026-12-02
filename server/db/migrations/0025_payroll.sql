CREATE TABLE "payroll_run_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"employee_name" text NOT NULL,
	"wage_account_id" uuid NOT NULL,
	"gross_cents" integer NOT NULL,
	"employee_taxes_cents" integer NOT NULL,
	"deductions_cents" integer NOT NULL,
	"reimbursements_cents" integer NOT NULL,
	"net_pay_cents" integer NOT NULL,
	"employer_taxes_cents" integer NOT NULL,
	"employer_contributions_cents" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text DEFAULT 'manual' NOT NULL,
	"check_date" date NOT NULL,
	"debit_date" date NOT NULL,
	"period_start" date,
	"period_end" date,
	"bank_account_id" uuid NOT NULL,
	"gross_cents" integer NOT NULL,
	"employee_taxes_cents" integer NOT NULL,
	"deductions_cents" integer NOT NULL,
	"reimbursements_cents" integer NOT NULL,
	"net_pay_cents" integer NOT NULL,
	"employer_taxes_cents" integer NOT NULL,
	"employer_contributions_cents" integer NOT NULL,
	"liability_cents" integer DEFAULT 0 NOT NULL,
	"withdrawals" jsonb NOT NULL,
	"reimbursement_account_id" uuid,
	"journal_entry_id" uuid NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"file_name" text,
	"memo" text,
	"void_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	CONSTRAINT "payroll_runs_status" CHECK ("payroll_runs"."status" in ('posted', 'void')),
	CONSTRAINT "payroll_runs_amounts_sane" CHECK ("payroll_runs"."gross_cents" >= 0 and "payroll_runs"."net_pay_cents" >= 0 and "payroll_runs"."liability_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "payroll_run_lines" ADD CONSTRAINT "payroll_run_lines_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_lines" ADD CONSTRAINT "payroll_run_lines_wage_account_id_ledger_accounts_id_fk" FOREIGN KEY ("wage_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_reimbursement_account_id_ledger_accounts_id_fk" FOREIGN KEY ("reimbursement_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payroll_run_lines_run_idx" ON "payroll_run_lines" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "payroll_runs_check_date_idx" ON "payroll_runs" USING btree ("check_date");--> statement-breakpoint
-- Payroll posts to these accounts by role, so renaming them in the chart keeps working.
-- The guard forbids changing an account's role; it is lifted only while the roles are first given.
ALTER TABLE "ledger_accounts" DISABLE TRIGGER "ledger_accounts_guard";--> statement-breakpoint
UPDATE "ledger_accounts" SET "system_key" = 'payroll_liabilities' WHERE "code" = '2200' AND "system_key" IS NULL;--> statement-breakpoint
UPDATE "ledger_accounts" SET "system_key" = 'officer_salary' WHERE "code" = '6460' AND "system_key" IS NULL;--> statement-breakpoint
UPDATE "ledger_accounts" SET "system_key" = 'staff_wages' WHERE "code" = '6465' AND "system_key" IS NULL;--> statement-breakpoint
UPDATE "ledger_accounts" SET "system_key" = 'payroll_taxes' WHERE "code" = '6470' AND "system_key" IS NULL;--> statement-breakpoint
UPDATE "ledger_accounts" SET "system_key" = 'payroll_fees' WHERE "code" = '6480' AND "system_key" IS NULL;--> statement-breakpoint
UPDATE "ledger_accounts" SET "system_key" = 'employee_benefits' WHERE "code" = '6490' AND "system_key" IS NULL;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ENABLE TRIGGER "ledger_accounts_guard";
