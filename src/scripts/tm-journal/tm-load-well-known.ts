/**
 * Load IP India's list of well-known trade marks (parsed by parse_well_known.py) into
 * `well_known_marks`.
 *
 *   tsx src/scripts/tm-journal/tm-load-well-known.ts <well_known.jsonl> [--sql <out.sql>]
 *
 * With --sql it writes re-runnable INSERT statements instead of touching the database, which is how
 * the list is shipped to the server (no Python needed there). Re-running replaces the whole list,
 * since each issue of the Registrar's list supersedes the last.
 *
 * An entry may name several marks ("MAHINDRA; MAHINDRA & MAHINDRA; M & M"), so each becomes a row.
 * An entry whose mark is only a logo picture has no name to match, so the owner's name is stored in
 * its place with markSource 'owner'; the search treats such a hit as a caution, not as the mark.
 */
import fs from "node:fs";
import readline from "node:readline";
import { markNorm } from "../../utils/trademarkMatch.js";

type Entry = { serial: number; mark: string; proprietor: string; authority: string; asOf: string };
type Row = {
  serial: number;
  markText: string;
  markNorm: string;
  markSource: "list" | "owner";
  proprietor: string;
  determinedBy: string;
  listAsOf: string;
};

// The owner field is "NAME LIMITED <address...>"; the brand is everything up to the legal-form word.
const LEGAL_END = /^(.*?\b(?:limited|ltd\.?|llp|llc|inc\.?|corporation|corpn\.?|gmbh|s\.a\.|s\.p\.a\.|b\.v\.|ag|company|co\.)),?(?:\s|$)/i;

export function ownerName(proprietor: string): string {
  const m = proprietor.match(LEGAL_END);
  const name = (m ? m[1] : proprietor.split(/\s+/).slice(0, 4).join(" ")).replace(/[,.]+$/, "").trim();
  return name.slice(0, 120);
}

export function rowsFor(e: Entry): Row[] {
  const base = { serial: e.serial, proprietor: e.proprietor.slice(0, 200), determinedBy: e.authority.slice(0, 200), listAsOf: e.asOf };
  const out = new Map<string, Row>();
  const add = (text: string, source: Row["markSource"]) => {
    const t = text.replace(/\s+/g, " ").trim();
    const n = markNorm(t);
    // Too short to mean anything ("M & M" becomes "mm"), or the cleaner left only punctuation.
    if (n.length < 3 || n.length > 200 || !/\p{L}{2}/u.test(t)) return;
    if (!out.has(n)) out.set(n, { ...base, markText: t, markNorm: n, markSource: source });
  };

  if (e.mark.trim()) {
    for (const part of e.mark.split(";")) {
      add(part, "list");
      // "ODONIL & ODOMOS" names two marks; "BATA & BATA FOAM" names the same one twice. Both fine.
      if (part.includes(" & ")) part.split(" & ").forEach((p) => add(p, "list"));
    }
  } else if (e.proprietor.trim()) {
    add(ownerName(e.proprietor), "owner");
  }
  return [...out.values()];
}

async function main() {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) throw new Error("usage: tm-load-well-known.ts <well_known.jsonl> [--sql out.sql]");
  const sqlOut = rest.includes("--sql") ? rest[rest.indexOf("--sql") + 1] : null;

  const rows: Row[] = [];
  const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8") });
  for await (const line of rl) if (line.trim()) rows.push(...rowsFor(JSON.parse(line)));

  const list = rows.filter((r) => r.markSource === "list").length;
  console.log(`${rows.length} marks (${list} named in the list, ${rows.length - list} stood in for by the owner's name)`);

  const esc = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const values = (r: Row) =>
    `(${r.serial}, ${esc(r.markText)}, ${esc(r.markNorm)}, ${esc(r.markSource)}, ${esc(r.proprietor)}, ${esc(r.determinedBy)}, ${esc(r.listAsOf)})`;
  const cols = "serial, mark_text, mark_norm, mark_source, proprietor, determined_by, list_as_of";

  if (sqlOut) {
    const sql = [
      "-- IP India's list of well-known trade marks, as parsed by parse_well_known.py. Replaces the previous list.",
      "BEGIN;",
      "DELETE FROM well_known_marks;",
      ...rows.map((r) => `INSERT INTO well_known_marks (${cols}) VALUES ${values(r)} ON CONFLICT (serial, mark_norm) DO NOTHING;`),
      "COMMIT;",
      "SELECT count(*) AS well_known_marks_loaded FROM well_known_marks;",
    ].join("\n");
    fs.writeFileSync(sqlOut, sql + "\n", "utf8");
    console.log(`wrote ${sqlOut}`);
    return;
  }

  const { db } = await import("../../config/db.js");
  const { sql } = await import("drizzle-orm");
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM well_known_marks`);
    for (const r of rows) {
      await tx.execute(
        sql.raw(`INSERT INTO well_known_marks (${cols}) VALUES ${values(r)} ON CONFLICT (serial, mark_norm) DO NOTHING`),
      );
    }
  });
  console.log("loaded");
}

// Run only when executed directly, so the helpers above can be imported.
if (process.argv[1]?.endsWith("tm-load-well-known.ts")) {
  main()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
