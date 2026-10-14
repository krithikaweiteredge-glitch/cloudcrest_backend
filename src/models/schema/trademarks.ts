import { pgTable, bigserial, varchar, text, integer, smallint, boolean, date, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { type InferSelectModel, type InferInsertModel } from "drizzle-orm";

/**
 * TRADE MARKS FROM THE IP INDIA JOURNAL.
 *
 * One row per advertised application, loaded from the weekly Trade Marks Journal
 * PDFs by src/scripts/tm-journal/. It backs the trade-mark screening layer of the
 * name check: "does a company name contain a word someone has applied to register
 * as a trade mark?" (Companies (Incorporation) Rules, rule 8A).
 *
 * COVERAGE: only marks the Registrar has *advertised* appear here, in the issues
 * that have been loaded. Pending, refused and abandoned filings, and anything
 * advertised before the earliest loaded issue, are absent — a clean result here is
 * "no conflict in the journals loaded", never "no conflict".
 *
 * `markText` is the word(s) in the mark. Typed word marks carry it as text in the
 * PDF (`markReadBy = 'journal-text'`); stylised and device marks are pictures, so
 * they have no words in the data unless someone typed them in (`markReadBy` says so)
 * for a mark with no words. The `mark*` keys below are what is searched.
 */
export const trademarks = pgTable(
  "trademarks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    applicationNo: varchar("application_no", { length: 20 }).notNull(),
    journalNo: integer("journal_no").notNull(),
    journalDate: date("journal_date"),
    filingDate: date("filing_date"),
    classNo: smallint("class_no"),
    proprietor: text("proprietor"),
    proprietorAddress: text("proprietor_address"),
    applicantType: varchar("applicant_type", { length: 80 }),
    goods: text("goods"),
    usedSince: varchar("used_since", { length: 80 }),
    jurisdiction: varchar("jurisdiction", { length: 60 }),
    // The words in the mark, as printed in the journal or typed in by hand.
    markText: text("mark_text"),
    // 'word' (typed in the journal) | 'image' (a picture; no words unless typed in).
    markKind: varchar("mark_kind", { length: 10 }).notNull(),
    // 'journal-text' (printed as text) | 'typed-by-hand'.
    markReadBy: varchar("mark_read_by", { length: 40 }),
    // Search keys derived from markText (see src/utils/trademarkMatch.ts).
    markNorm: varchar("mark_norm", { length: 255 }),
    markStem: varchar("mark_stem", { length: 255 }),
    markPhonetic: varchar("mark_phonetic", { length: 255 }),
    // Path of the mark picture under uploads/trademarks/, for review by a person.
    imageFile: varchar("image_file", { length: 160 }),
    sourceFile: varchar("source_file", { length: 160 }),
    pageNo: integer("page_no"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    applicationJournalIdx: uniqueIndex("trademarks_application_journal_idx").on(t.applicationNo, t.journalNo),
    markNormIdx: index("trademarks_mark_norm_idx").on(t.markNorm),
    // Trigram index: lets the search find a mark one letter off ("Cane" / "ane") without a scan.
    markNormTrgmIdx: index("trademarks_mark_norm_trgm_idx").using("gin", t.markNorm.op("gin_trgm_ops")),
    markStemIdx: index("trademarks_mark_stem_idx").on(t.markStem),
    markPhoneticIdx: index("trademarks_mark_phonetic_idx").on(t.markPhonetic),
    classIdx: index("trademarks_class_idx").on(t.classNo),
  }),
);

/**
 * AUDIT LOG of trade mark searches, kept so a result can be defended later: what was asked, for
 * which classes, how fresh the data was, and what was said. No user identity or address is stored.
 */
export const trademarkSearchLog = pgTable(
  "trademark_search_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    query: text("query").notNull(),
    // The classes asked about, own class first ("5,35,42,44"); empty when none was chosen.
    classes: varchar("classes", { length: 40 }),
    risk: varchar("risk", { length: 6 }).notNull(),
    matchCount: integer("match_count").notNull(),
    // Whether the registered-marks source (TradeMarx) contributed to this answer.
    registeredMarksChecked: boolean("registered_marks_checked").notNull().default(false),
    // The newest journal issue the stored data covered at the time.
    journalDataAsOf: date("journal_data_as_of"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    createdIdx: index("trademark_search_log_created_idx").on(t.createdAt),
  }),
);

/**
 * IP INDIA'S LIST OF WELL-KNOWN TRADE MARKS.
 *
 * Well-known marks are protected in every class (Trade Marks Act 1999, ss 2(1)(zg) and 11(2)), so
 * a name containing one is high risk whatever the business does. Loaded from the Registrar's dated
 * consolidated PDF by src/scripts/tm-journal/parse_well_known.py; reload when a new one is issued.
 *
 * `markSource` says where `markText` came from: 'list' is the mark as printed in the list;
 * 'owner' means the list shows that mark only as a logo picture, so the owner's brand name stands
 * in for it. An owner-brand hit is a caution (amber), never an identical-mark finding.
 */
export const wellKnownMarks = pgTable(
  "well_known_marks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    // The entry's serial number in the Registrar's list.
    serial: integer("serial").notNull(),
    markText: text("mark_text").notNull(),
    markNorm: varchar("mark_norm", { length: 255 }).notNull(),
    markSource: varchar("mark_source", { length: 8 }).notNull(),
    proprietor: text("proprietor"),
    determinedBy: text("determined_by"),
    // The "as of" date printed on the list this row came from.
    listAsOf: date("list_as_of"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("well_known_marks_serial_norm_idx").on(t.serial, t.markNorm),
    normIdx: index("well_known_marks_norm_idx").on(t.markNorm),
  }),
);

/**
 * BUSINESS ACTIVITY -> NICE CLASSES, editable by an admin.
 *
 * What the applicant says the company will mainly do decides which trade mark classes are "their
 * own" (red) and which are "related" (amber). `classes` is the own class first, then the related
 * ones ("42,9,35,41"); `nicPrefixes` are NIC 2008 code prefixes that map to this activity, so a
 * typed NIC code finds it ("62,63" covers 6201, 6311 ...). The longest matching prefix wins.
 */
export const trademarkActivities = pgTable(
  "trademark_activities",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    label: varchar("label", { length: 120 }).notNull(),
    classes: varchar("classes", { length: 60 }).notNull(),
    nicPrefixes: varchar("nic_prefixes", { length: 120 }).notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    labelIdx: uniqueIndex("trademark_activities_label_idx").on(t.label),
  }),
);

export type Trademark = InferSelectModel<typeof trademarks>;
export type NewTrademark = InferInsertModel<typeof trademarks>;
