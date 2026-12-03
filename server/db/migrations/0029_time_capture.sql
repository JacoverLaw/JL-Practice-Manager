CREATE TYPE "public"."capture_source" AS ENUM('gmail', 'calendar');--> statement-breakpoint
CREATE TYPE "public"."capture_status" AS ENUM('pending', 'accepted', 'dismissed');--> statement-breakpoint
CREATE TABLE "capture_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" "capture_source" NOT NULL,
	"external_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"worked_on" date NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"snippet" text DEFAULT '' NOT NULL,
	"people" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duration_minutes" integer,
	"is_call" boolean DEFAULT false NOT NULL,
	"matter_id" uuid,
	"match_reason" text,
	"alternatives" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "capture_status" DEFAULT 'pending' NOT NULL,
	"time_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "capture_rules" (
	"email" text PRIMARY KEY NOT NULL,
	"matter_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "capture_items" ADD CONSTRAINT "capture_items_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_items" ADD CONSTRAINT "capture_items_time_entry_id_time_entries_id_fk" FOREIGN KEY ("time_entry_id") REFERENCES "public"."time_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_rules" ADD CONSTRAINT "capture_rules_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "capture_items_source_external_idx" ON "capture_items" USING btree ("source","external_id");--> statement-breakpoint
CREATE INDEX "capture_items_status_day_idx" ON "capture_items" USING btree ("status","worked_on");