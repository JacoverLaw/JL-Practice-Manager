-- Ties clients and matters to their Google Drive folders, by Drive's folder id.
ALTER TABLE "contacts" ADD COLUMN "drive_folder_id" text;--> statement-breakpoint
ALTER TABLE "matters" ADD COLUMN "drive_folder_id" text;