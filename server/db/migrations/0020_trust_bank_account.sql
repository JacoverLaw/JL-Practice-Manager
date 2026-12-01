-- The client trust account joins the bank accounts whose statements are brought in.
-- Its lines can only be matched to trust entries; see categorize() in server/utils/bank.ts.
INSERT INTO "bank_accounts" ("name", "kind", "ledger_account_id")
  SELECT 'Chase IOLTA (trust)', 'trust', "id" FROM "ledger_accounts" WHERE "system_key" = 'trust_bank'
  ON CONFLICT ("ledger_account_id") DO NOTHING;
