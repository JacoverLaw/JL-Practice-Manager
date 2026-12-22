-- LEDES e-billing files: UTBMS codes on invoice lines, and how each client takes its files.
ALTER TABLE "contacts" ADD COLUMN "ledes" jsonb;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "task_code" text;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "activity_code" text;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "expense_code" text;