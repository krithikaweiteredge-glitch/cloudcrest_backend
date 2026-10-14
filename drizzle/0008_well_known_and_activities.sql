-- Well-known trade marks (IP India's consolidated list) and the admin-editable mapping from a
-- business activity / NIC code to trade mark classes. Used by GET /api/trademarks/search and
-- GET /api/trademarks/activities.
CREATE TABLE IF NOT EXISTS "well_known_marks" (
  "id" bigserial PRIMARY KEY,
  "serial" integer NOT NULL,
  "mark_text" text NOT NULL,
  "mark_norm" varchar(255) NOT NULL,
  "mark_source" varchar(8) NOT NULL,
  "proprietor" text,
  "determined_by" text,
  "list_as_of" date,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "well_known_marks_serial_norm_idx" ON "well_known_marks" ("serial", "mark_norm");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "well_known_marks_norm_idx" ON "well_known_marks" ("mark_norm");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "trademark_activities" (
  "id" bigserial PRIMARY KEY,
  "label" varchar(120) NOT NULL,
  "classes" varchar(60) NOT NULL,
  "nic_prefixes" varchar(120) DEFAULT '' NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "trademark_activities_label_idx" ON "trademark_activities" ("label");--> statement-breakpoint
-- Starting list; an admin edits it from the console. Re-running never overwrites an edit.
INSERT INTO "trademark_activities" ("label", "classes", "nic_prefixes", "sort_order") VALUES
  ('IT, software & technology', '42,9,35,41', '62,63,5820', 0),
  ('E-commerce & retail trading', '35,9,39', '47,46', 10),
  ('Pharmaceuticals', '5,35,42,44', '21', 20),
  ('Healthcare & clinics', '44,5,10,35', '86,87', 30),
  ('Restaurants, hospitality & food service', '43,29,30,32,35', '56,55', 40),
  ('Food products & packaged foods', '29,30,31,35,43', '10', 50),
  ('Beverages', '32,33,35,43', '11', 60),
  ('Clothing, apparel & footwear', '25,35,18,24', '14,1520', 70),
  ('Textiles & fabrics', '24,23,25,35', '13', 80),
  ('Jewellery & watches', '14,35,18', '321,2652', 90),
  ('Cosmetics & personal care', '3,35,5,44', '2023,9602', 100),
  ('Education & training', '41,9,16,35', '85', 110),
  ('Film, media & entertainment', '41,9,35', '59,60,90', 120),
  ('Advertising & marketing', '35,41,38,42', '73', 130),
  ('Consulting & professional services', '35,36,41,42', '69,70,71,74', 140),
  ('Finance, insurance & investments', '36,35,9,42', '64,65,66', 150),
  ('Real estate & property', '36,37,35,42', '68', 160),
  ('Construction & building materials', '37,19,6,35', '41,42,43', 170),
  ('Logistics, transport & travel', '39,35,42,12', '49,50,51,52,53,79', 180),
  ('Telecom & internet services', '38,9,42,35', '61', 190),
  ('Automobiles & spare parts', '12,7,37,35', '29,45', 200),
  ('Machinery & industrial equipment', '7,8,37,42,35', '28,25', 210),
  ('Electronics & electricals', '9,11,35,42', '26,27', 220),
  ('Furniture & home goods', '20,21,24,35', '31', 230),
  ('Toys, games & sports goods', '28,35,41,9', '3240,3230', 240),
  ('Agriculture & farm produce', '31,1,35,44', '01,02,03', 250),
  ('Chemicals, paints & plastics', '1,2,17,35', '20,22', 260),
  ('Paper, printing & stationery', '16,35,40,41', '17,18', 270)
ON CONFLICT ("label") DO NOTHING;
