CREATE TABLE "integrations" (
	"key" text PRIMARY KEY NOT NULL,
	"secrets_enc" text,
	"account_label" text,
	"connected_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
