-- Intake: the engagement letter made in Drive, its signed copy, and the retainer paid into trust through Confido.
ALTER TABLE "intakes" ADD COLUMN "drive_folder_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "letter_doc_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "letter_doc_name" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "letter_made_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "signed_file_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "signed_file_name" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "retainer_cents" integer;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "retainer_link_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "retainer_link_url" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "retainer_paid_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "retainer_paid_on" date;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "retainer_trust_id" uuid;