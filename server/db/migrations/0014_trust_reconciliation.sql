CREATE TABLE "trust_reconciliation_items" (
	"reconciliation_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	CONSTRAINT "trust_reconciliation_items_reconciliation_id_transaction_id_pk" PRIMARY KEY("reconciliation_id","transaction_id"),
	CONSTRAINT "trust_reconciliation_items_transaction_id_unique" UNIQUE("transaction_id")
);
--> statement-breakpoint
CREATE TABLE "trust_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"statement_date" date NOT NULL,
	"statement_balance_cents" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"notes" text,
	"result" jsonb,
	"completed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trust_reconciliation_items" ADD CONSTRAINT "trust_reconciliation_items_reconciliation_id_trust_reconciliations_id_fk" FOREIGN KEY ("reconciliation_id") REFERENCES "public"."trust_reconciliations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_reconciliation_items" ADD CONSTRAINT "trust_reconciliation_items_transaction_id_trust_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."trust_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_reconciliations" ADD CONSTRAINT "trust_reconciliations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trust_reconciliations_date_idx" ON "trust_reconciliations" USING btree ("statement_date");--> statement-breakpoint
-- Only one reconciliation may be in progress at a time.
CREATE UNIQUE INDEX "trust_reconciliations_one_draft" ON "trust_reconciliations" ((1)) WHERE "status" = 'draft';--> statement-breakpoint
-- A completed reconciliation is a fixed record.
CREATE FUNCTION trust_reconciliation_locked() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; rid uuid;
BEGIN
  IF TG_TABLE_NAME = 'trust_reconciliations' THEN
    IF OLD.status = 'completed' THEN
      RAISE EXCEPTION 'a completed reconciliation cannot be changed or deleted' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    IF TG_OP = 'INSERT' THEN rid := NEW.reconciliation_id; ELSE rid := OLD.reconciliation_id; END IF;
    SELECT status INTO st FROM trust_reconciliations WHERE id = rid;
    IF st = 'completed' THEN
      RAISE EXCEPTION 'a completed reconciliation cannot be changed or deleted' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trust_reconciliations_locked BEFORE UPDATE OR DELETE ON "trust_reconciliations" FOR EACH ROW EXECUTE FUNCTION trust_reconciliation_locked();--> statement-breakpoint
CREATE TRIGGER trust_reconciliation_items_locked BEFORE INSERT OR UPDATE OR DELETE ON "trust_reconciliation_items" FOR EACH ROW EXECUTE FUNCTION trust_reconciliation_locked();
