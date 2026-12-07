-- Intake: prospective clients, from first contact until they become a client or do not.
CREATE TYPE "public"."intake_stage" AS ENUM('inquiry', 'consult', 'engagement', 'ready', 'converted', 'not_hired', 'declined');--> statement-breakpoint
CREATE TABLE "intakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"person_id" uuid,
	"title" text NOT NULL,
	"stage" "intake_stage" DEFAULT 'inquiry' NOT NULL,
	"source" text,
	"referred_by" text,
	"description" text,
	"marks" text,
	"goods_services" text,
	"deadline" text,
	"other_parties" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consult_at" timestamp with time zone,
	"consult_notes" text,
	"template_id" uuid,
	"billing_mode" "billing_mode",
	"hourly_rate_cents" integer,
	"flat_fee_cents" integer,
	"conflict_cleared_at" timestamp with time zone,
	"conflict_cleared_by" uuid,
	"letter_sent_at" timestamp with time zone,
	"letter_signed_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_reason" text,
	"matter_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conflict_checks" ADD COLUMN "intake_id" uuid;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_person_id_contacts_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_template_id_matter_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."matter_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_conflict_cleared_by_users_id_fk" FOREIGN KEY ("conflict_cleared_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intakes_contact_idx" ON "intakes" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "intakes_person_idx" ON "intakes" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "intakes_stage_idx" ON "intakes" USING btree ("stage");--> statement-breakpoint
ALTER TABLE "conflict_checks" ADD CONSTRAINT "conflict_checks_intake_id_intakes_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."intakes"("id") ON DELETE cascade ON UPDATE no action;