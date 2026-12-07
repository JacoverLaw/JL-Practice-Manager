-- Intake: where a prospect came from (an email or a form response), and the consult's Calendar event and meeting note.
ALTER TABLE "intakes" ADD COLUMN "gmail_message_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "form_response_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "consult_event_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "meeting_note_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "intakes_form_response_idx" ON "intakes" USING btree ("form_response_id");