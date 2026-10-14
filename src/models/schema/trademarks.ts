import { pgTable, bigserial, varchar, text, integer, smallint, date, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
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

export type Trademark = InferSelectModel<typeof trademarks>;
export type NewTrademark = InferInsertModel<typeof trademarks>;
