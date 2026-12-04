CREATE TABLE "reset_carryover" (
	"kind" text NOT NULL,
	"clio_id" bigint NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reset_carryover_kind_clio_id_pk" PRIMARY KEY("kind","clio_id")
);
