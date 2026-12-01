-- The firm is an S corporation that runs payroll through Gusto: accounts for
-- salary, payroll taxes and the payroll service, and shareholder wording on
-- the equity accounts where they still carry their original names.
INSERT INTO "ledger_accounts" ("code", "name", "type", "system_key") VALUES
  ('2200', 'Payroll liabilities', 'liability', NULL),
  ('6460', 'Officer salary', 'expense', NULL),
  ('6465', 'Staff wages', 'expense', NULL),
  ('6470', 'Payroll taxes', 'expense', NULL),
  ('6480', 'Payroll service fees', 'expense', NULL),
  ('6490', 'Employee benefits', 'expense', NULL)
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
UPDATE "ledger_accounts" SET "name" = 'Shareholder contributions' WHERE "code" = '3100' AND "name" = 'Owner contributions';--> statement-breakpoint
UPDATE "ledger_accounts" SET "name" = 'Shareholder distributions' WHERE "code" = '3200' AND "name" = 'Owner draws';--> statement-breakpoint
UPDATE "ledger_accounts" SET "name" = 'Shareholder''s equity' WHERE "code" = '3000' AND "name" = 'Owner''s equity';
