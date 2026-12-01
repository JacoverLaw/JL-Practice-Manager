CREATE TYPE "public"."account_type" AS ENUM('asset', 'liability', 'equity', 'income', 'expense');--> statement-breakpoint
CREATE TYPE "public"."trust_kind" AS ENUM('deposit', 'disbursement', 'invoice_payment', 'reversal');--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"date" date NOT NULL,
	"memo" text DEFAULT '' NOT NULL,
	"source" text NOT NULL,
	"reverses_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_reverses_id_unique" UNIQUE("reverses_id")
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"debit_cents" bigint DEFAULT 0 NOT NULL,
	"credit_cents" bigint DEFAULT 0 NOT NULL,
	"matter_id" uuid,
	"client_id" uuid,
	CONSTRAINT "journal_lines_one_side" CHECK (("journal_lines"."debit_cents" > 0 and "journal_lines"."credit_cents" = 0) or ("journal_lines"."credit_cents" > 0 and "journal_lines"."debit_cents" = 0))
);
--> statement-breakpoint
CREATE TABLE "ledger_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" "account_type" NOT NULL,
	"system_key" text,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_code_unique" UNIQUE("code"),
	CONSTRAINT "ledger_accounts_system_key_unique" UNIQUE("system_key")
);
--> statement-breakpoint
CREATE TABLE "trust_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"matter_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"kind" "trust_kind" NOT NULL,
	"date" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"party" text DEFAULT '' NOT NULL,
	"method" text,
	"reference" text,
	"memo" text DEFAULT '' NOT NULL,
	"invoice_id" uuid,
	"reverses_id" uuid,
	"journal_entry_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trust_transactions_reverses_id_unique" UNIQUE("reverses_id"),
	CONSTRAINT "trust_transactions_sign" CHECK ("trust_transactions"."amount_cents" <> 0 and ("trust_transactions"."kind" = 'reversal' or ("trust_transactions"."kind" = 'deposit') = ("trust_transactions"."amount_cents" > 0)))
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "trust_transaction_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "journal_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reverses_id_journal_entries_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_client_id_contacts_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_transactions" ADD CONSTRAINT "trust_transactions_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_transactions" ADD CONSTRAINT "trust_transactions_client_id_contacts_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_transactions" ADD CONSTRAINT "trust_transactions_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_transactions" ADD CONSTRAINT "trust_transactions_reverses_id_trust_transactions_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."trust_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_transactions" ADD CONSTRAINT "trust_transactions_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_transactions" ADD CONSTRAINT "trust_transactions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "journal_entries_date_idx" ON "journal_entries" USING btree ("date");--> statement-breakpoint
CREATE INDEX "journal_lines_entry_idx" ON "journal_lines" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "trust_transactions_matter_idx" ON "trust_transactions" USING btree ("matter_id","date");--> statement-breakpoint
CREATE INDEX "trust_transactions_client_idx" ON "trust_transactions" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_trust_transaction_id_trust_transactions_id_fk" FOREIGN KEY ("trust_transaction_id") REFERENCES "public"."trust_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- The accounts the app posts to by itself.
INSERT INTO "ledger_accounts" ("code", "name", "type", "system_key") VALUES
  ('1000', 'Operating account (Chase)', 'asset', 'operating_bank'),
  ('1050', 'Client trust account (Chase IOLTA)', 'asset', 'trust_bank'),
  ('2100', 'Client funds held in trust', 'liability', 'client_trust_funds'),
  ('4000', 'Client payments received', 'income', 'fee_income');--> statement-breakpoint
-- The books and the trust ledger are append-only: a mistake is undone by a reversing row.
CREATE FUNCTION ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows cannot be changed or deleted; record a reversal instead', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER journal_entries_append_only BEFORE UPDATE OR DELETE ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION ledger_append_only();--> statement-breakpoint
CREATE TRIGGER journal_lines_append_only BEFORE UPDATE OR DELETE ON "journal_lines" FOR EACH ROW EXECUTE FUNCTION ledger_append_only();--> statement-breakpoint
CREATE TRIGGER trust_transactions_append_only BEFORE UPDATE OR DELETE ON "trust_transactions" FOR EACH ROW EXECUTE FUNCTION ledger_append_only();--> statement-breakpoint
-- Every journal entry must balance by the time its transaction commits.
CREATE FUNCTION journal_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE diff bigint;
BEGIN
  SELECT coalesce(sum(debit_cents), 0) - coalesce(sum(credit_cents), 0) INTO diff FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF diff <> 0 THEN
    RAISE EXCEPTION 'journal entry % does not balance (off by % cents)', NEW.entry_id, diff USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON "journal_lines" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_entry_balanced();--> statement-breakpoint
-- No client matter may ever hold less than zero in trust, on any day.
CREATE FUNCTION trust_no_overdraft() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE low bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.matter_id::text, 0));
  SELECT min(running) INTO low FROM (
    SELECT sum(amount_cents) OVER (ORDER BY "date", created_at, amount_cents DESC, id) AS running
    FROM trust_transactions WHERE matter_id = NEW.matter_id
  ) r;
  IF low < 0 THEN
    RAISE EXCEPTION 'trust balance for matter % would fall below zero', NEW.matter_id USING ERRCODE = 'check_violation', CONSTRAINT = 'trust_no_overdraft';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER trust_transactions_no_overdraft AFTER INSERT ON "trust_transactions" FOR EACH ROW EXECUTE FUNCTION trust_no_overdraft();
