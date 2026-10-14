-- Audit log of trade mark searches (GET /api/trademarks/search): what was asked, which classes,
-- how fresh the data was and what was answered, so a result can be defended later.
-- No user identity or IP address is stored.
CREATE TABLE IF NOT EXISTS "trademark_search_log" (
  "id" bigserial PRIMARY KEY,
  "query" text NOT NULL,
  "classes" varchar(40),
  "risk" varchar(6) NOT NULL,
  "match_count" integer NOT NULL,
  "registered_marks_checked" boolean DEFAULT false NOT NULL,
  "journal_data_as_of" date,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trademark_search_log_created_idx" ON "trademark_search_log" ("created_at");
