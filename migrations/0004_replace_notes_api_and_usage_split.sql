CREATE TABLE "notes" (
	"id" uuid DEFAULT uuidv7() NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_notes" PRIMARY KEY("id")
);
--> statement-breakpoint
CREATE INDEX "idx_notes_user" ON "notes" USING btree ("user_id","id");--> statement-breakpoint
ALTER TABLE "token_usage" DROP COLUMN "guardrail_input_tokens";--> statement-breakpoint
ALTER TABLE "token_usage" DROP COLUMN "guardrail_output_tokens";--> statement-breakpoint
ALTER TABLE "token_usage" DROP COLUMN "guardrail_cache_read_input_tokens";--> statement-breakpoint
ALTER TABLE "token_usage" DROP COLUMN "guardrail_cache_write_input_tokens";