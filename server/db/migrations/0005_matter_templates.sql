CREATE TABLE "matter_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"title_hint" text,
	"practice_area" text,
	"description" text,
	"billing_mode" "billing_mode" DEFAULT 'flat_fee' NOT NULL,
	"hourly_rate_cents" integer,
	"flat_fee_cents" integer,
	"tag_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "matters" ADD COLUMN "template_id" uuid;--> statement-breakpoint
ALTER TABLE "matters" ADD CONSTRAINT "matters_template_id_matter_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."matter_templates"("id") ON DELETE set null ON UPDATE no action;