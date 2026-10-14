/**
 * Load a parsed journal (records.jsonl from parse_journal.py) into `trademarks`.
 *
 *   tsx src/scripts/tm-journal/tm-load.ts <records.jsonl> [--marks marks.json]
 *
 * `--marks` is an optional { "<applicationNo>": "words in the mark" } file typed by hand
 * for picture marks. Typed word marks need no such file: their
 * text is already in the record. Re-running is safe — a row is keyed on
 * (application number, journal number) and is updated in place.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { db } from "../../config/db.js";
import { trademarks, type NewTrademark } from "../../models/schema.js";
import { sql } from "drizzle-orm";
import { keysForMark } from "../../utils/trademarkMatch.js";

type Rec = {
  applicationNo: string;
  journalNo: string | null;
  journalDate: string | null;
  filingDate: string | null;
  proprietor: string | null;
  address: string | null;
  applicantType: string | null;
  classNo: number | null;
  goods: string | null;
  usedSince: string | null;
  jurisdiction: string | null;
  markText: string | null;
  page: number;
  source: string;
  imageFile: string | null;
};

/** "05/10/2026" or "12-09-2024" -> "2026-10-05"; anything else -> null. */
function isoDate(d: string | null): string | null {
  const m = d?.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

async function main() {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) throw new Error("usage: tm-load.ts <records.jsonl> [--marks marks.json]");
  const marksFlag = rest.indexOf("--marks");
  // "<applicationNo>": "words in the mark", typed by hand for picture marks.
  const read: Record<string, string> = marksFlag >= 0 ? JSON.parse(fs.readFileSync(rest[marksFlag + 1], "utf8")) : {};

  // Images live next to the records; store the path relative to uploads/trademarks.
  const batchDir = path.basename(path.dirname(path.resolve(file)));

  const rows: NewTrademark[] = [];
  const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8") });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const r: Rec = JSON.parse(line);
    const isWord = !!r.markText;
    const text = r.markText ?? read[r.applicationNo] ?? null;
    const readBy = isWord ? "journal-text" : text ? "typed-by-hand" : null;
    const keys = keysForMark(text);
    rows.push({
      applicationNo: r.applicationNo,
      journalNo: Number(r.journalNo),
      journalDate: isoDate(r.journalDate),
      filingDate: isoDate(r.filingDate),
      classNo: r.classNo,
      proprietor: r.proprietor,
      proprietorAddress: r.address,
      applicantType: r.applicantType,
      goods: r.goods,
      usedSince: r.usedSince,
      jurisdiction: r.jurisdiction,
      markText: text,
      markKind: isWord ? "word" : "image",
      markReadBy: readBy,
      markNorm: keys?.norm ?? null,
      markStem: keys?.stem ?? null,
      markPhonetic: keys?.phonetic || null,
      imageFile: r.imageFile ? `${batchDir}/images/${r.imageFile}` : null,
      sourceFile: r.source,
      pageNo: r.page,
    });
  }

  for (let i = 0; i < rows.length; i += 500) {
    await db
      .insert(trademarks)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: [trademarks.applicationNo, trademarks.journalNo],
        set: {
          markText: sql`excluded.mark_text`,
          markKind: sql`excluded.mark_kind`,
          markReadBy: sql`excluded.mark_read_by`,
          markNorm: sql`excluded.mark_norm`,
          markStem: sql`excluded.mark_stem`,
          markPhonetic: sql`excluded.mark_phonetic`,
          proprietor: sql`excluded.proprietor`,
          goods: sql`excluded.goods`,
          imageFile: sql`excluded.image_file`,
        },
      });
  }

  const searchable = rows.filter((r) => r.markNorm).length;
  console.log(`loaded ${rows.length} records (${searchable} with searchable mark text)`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
