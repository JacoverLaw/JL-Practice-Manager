CREATE TABLE "clio_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"summary" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "clio_id" bigint;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "clio_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "matters" ADD COLUMN "clio_id" bigint;--> statement-breakpoint
ALTER TABLE "matters" ADD COLUMN "clio_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clio_imports" ADD CONSTRAINT "clio_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_clio_id_unique" UNIQUE("clio_id");--> statement-breakpoint
ALTER TABLE "matters" ADD CONSTRAINT "matters_clio_id_unique" UNIQUE("clio_id");