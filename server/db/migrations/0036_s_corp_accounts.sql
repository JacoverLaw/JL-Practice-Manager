-- Accounts an S corporation's books and return need that the first chart left out.
-- 3000 becomes Capital stock (what the shareholder paid in for the shares).
UPDATE "ledger_accounts" SET "name" = 'Capital stock' WHERE "code" = '3000' AND "name" = 'Shareholder''s equity';--> statement-breakpoint
-- Retained earnings carries earnings from before the books began (the opening balance).
-- Later years' earnings are still worked out on the balance sheet, not closed into it.
DO $$
DECLARE c int := 3800;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE system_key = 'retained_earnings') THEN
    WHILE EXISTS (SELECT 1 FROM ledger_accounts WHERE code = c::text) LOOP c := c + 10; END LOOP;
    INSERT INTO ledger_accounts (code, name, type, system_key) VALUES (c::text, 'Retained earnings', 'equity', 'retained_earnings');
  END IF;
END $$;--> statement-breakpoint
INSERT INTO "ledger_accounts" ("code", "name", "type", "system_key") VALUES
  ('1500', 'Furniture and equipment', 'asset', NULL),
  ('1590', 'Accumulated depreciation', 'asset', NULL),
  ('2250', 'Retirement contributions payable', 'liability', NULL),
  ('6260', 'Malpractice insurance', 'expense', NULL),
  ('6420', 'Postage and delivery', 'expense', NULL),
  ('6475', 'Officer health insurance', 'expense', NULL),
  ('6495', 'Retirement plan contributions', 'expense', NULL),
  ('6560', 'Legal research', 'expense', NULL),
  ('6800', 'Depreciation', 'expense', NULL),
  ('6950', 'Charitable contributions', 'expense', NULL),
  ('6960', 'Nondeductible expenses', 'expense', NULL)
ON CONFLICT ("code") DO NOTHING;
