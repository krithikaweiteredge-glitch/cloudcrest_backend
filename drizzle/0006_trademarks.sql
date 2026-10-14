-- Trade marks advertised in the IP India Trade Marks Journal, loaded weekly by
-- src/scripts/tm-journal/ and searched by the name check's trade-mark screening
-- (GET /api/trademarks/search). Only advertised marks from the issues loaded
-- appear here; see the note on `trademarks` in src/models/schema/trademarks.ts.
-- pg_trgm powers the fuzzy "looks like" match. It ships with PostgreSQL (contrib) and is a
-- trusted extension, so a database owner can create it without superuser rights.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "trademarks" (
  "id" bigserial PRIMARY KEY,
  "application_no" varchar(20) NOT NULL,
  "journal_no" integer NOT NULL,
  "journal_date" date,
  "filing_date" date,
  "class_no" smallint,
  "proprietor" text,
  "proprietor_address" text,
  "applicant_type" varchar(80),
  "goods" text,
  "used_since" varchar(80),
  "jurisdiction" varchar(60),
  "mark_text" text,
  "mark_kind" varchar(10) NOT NULL,
  "mark_read_by" varchar(40),
  "mark_norm" varchar(255),
  "mark_stem" varchar(255),
  "mark_phonetic" varchar(255),
  "image_file" varchar(160),
  "source_file" varchar(160),
  "page_no" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "trademarks_application_journal_idx" ON "trademarks" ("application_no", "journal_no");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trademarks_mark_norm_idx" ON "trademarks" ("mark_norm");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trademarks_mark_stem_idx" ON "trademarks" ("mark_stem");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trademarks_mark_phonetic_idx" ON "trademarks" ("mark_phonetic");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trademarks_class_idx" ON "trademarks" ("class_no");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trademarks_mark_norm_trgm_idx" ON "trademarks" USING gin ("mark_norm" gin_trgm_ops);
