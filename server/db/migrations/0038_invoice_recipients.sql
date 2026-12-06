-- Who invoices, reminders and receipts are emailed to: a list per client, or per matter in place of the client's.
CREATE TABLE "invoice_recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid,
	"matter_id" uuid,
	"contact_id" uuid,
	"email" text,
	"cc" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "invoice_recipients_one_owner" CHECK (("invoice_recipients"."client_id" is null) <> ("invoice_recipients"."matter_id" is null)),
	CONSTRAINT "invoice_recipients_who" CHECK (("invoice_recipients"."contact_id" is null) <> ("invoice_recipients"."email" is null))
);
--> statement-breakpoint
ALTER TABLE "invoice_recipients" ADD CONSTRAINT "invoice_recipients_client_id_contacts_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_recipients" ADD CONSTRAINT "invoice_recipients_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_recipients" ADD CONSTRAINT "invoice_recipients_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_recipients_client_idx" ON "invoice_recipients" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "invoice_recipients_matter_idx" ON "invoice_recipients" USING btree ("matter_id");