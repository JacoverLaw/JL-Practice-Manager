-- A fuller chart of accounts for a cash-basis law firm. Client payments now
-- split into fees and reimbursed costs, so the single income account becomes
-- "Legal fees". Accounts with a system_key are ones the app posts to itself.
UPDATE "ledger_accounts" SET "name" = 'Legal fees' WHERE "system_key" = 'fee_income';--> statement-breakpoint
INSERT INTO "ledger_accounts" ("code", "name", "type", "system_key") VALUES
  ('1300', 'Client costs advanced', 'asset', 'client_costs_advanced'),
  ('2000', 'Credit card (Chase)', 'liability', 'credit_card'),
  ('3000', 'Owner''s equity', 'equity', NULL),
  ('3100', 'Owner contributions', 'equity', NULL),
  ('3200', 'Owner draws', 'equity', NULL),
  ('3900', 'Opening balances', 'equity', 'opening_balances'),
  ('4100', 'Reimbursed client costs', 'income', 'reimbursed_costs'),
  ('4900', 'Interest and other income', 'income', NULL),
  ('6000', 'Advertising and marketing', 'expense', NULL),
  ('6050', 'Bank and merchant fees', 'expense', NULL),
  ('6100', 'Contract labor', 'expense', NULL),
  ('6150', 'Continuing legal education', 'expense', NULL),
  ('6200', 'Dues and subscriptions', 'expense', NULL),
  ('6250', 'Insurance', 'expense', NULL),
  ('6300', 'Licenses and registrations', 'expense', NULL),
  ('6350', 'Meals', 'expense', NULL),
  ('6400', 'Office supplies and expenses', 'expense', NULL),
  ('6450', 'Professional fees', 'expense', NULL),
  ('6500', 'Rent', 'expense', NULL),
  ('6550', 'Software and technology', 'expense', NULL),
  ('6600', 'Telephone and internet', 'expense', NULL),
  ('6650', 'Travel', 'expense', NULL),
  ('6700', 'Taxes', 'expense', NULL),
  ('6750', 'Client costs paid', 'expense', 'client_costs_paid'),
  ('6900', 'Other expenses', 'expense', NULL)
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
-- An account that has entries keeps its type, and no account is ever deleted once used.
CREATE FUNCTION ledger_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.system_key IS NOT NULL OR EXISTS (SELECT 1 FROM journal_lines WHERE account_id = OLD.id) THEN
      RAISE EXCEPTION 'account % is in use and cannot be deleted', OLD.code USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.type <> OLD.type AND EXISTS (SELECT 1 FROM journal_lines WHERE account_id = OLD.id) THEN
    RAISE EXCEPTION 'account % has entries, so its type cannot change', OLD.code USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'the role of account % cannot change', OLD.code USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER ledger_accounts_guard BEFORE UPDATE OR DELETE ON "ledger_accounts" FOR EACH ROW EXECUTE FUNCTION ledger_account_guard();
