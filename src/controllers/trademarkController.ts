import { Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "../config/db.js";
import { trademarkSearchLog } from "../models/schema.js";
import { editDistance, keysForName, markNorm, phoneticKey, SKIP_WORDS, type QueryKeys } from "../utils/trademarkMatch.js";
import { searchTrademarx, trademarxEnabled, trademarxRemaining, type TmxRow } from "../utils/trademarx.js";

/** How a stored mark relates to the proposed name, most to least serious. */
type MatchKind =
  | "exact"
  | "same-brand"
  | "sounds-like"
  | "looks-like"
  | "shares-first-word"
  | "starts-with"
  | "contains-word";

// The order here is the rank stored in the query, so it is also the order results sort in.
const KINDS: MatchKind[] = [
  "exact",
  "same-brand",
  "sounds-like",
  "looks-like",
  "shares-first-word",
  "starts-with",
  "contains-word",
];
const RANK = Object.fromEntries(KINDS.map((k, i) => [k, i])) as Record<MatchKind, number>;

type ClassMatch = "same" | "adjacent" | "other" | null;

/** One conflicting mark as returned to the client, whichever source it came from. */
type TmMatch = {
  applicationNo: string;
  mark: string;
  markKind: string;
  readBy: string | null;
  class: number | null;
  proprietor: string | null;
  status: string;
  source: "journal" | "trademarx" | "journal+trademarx" | "well-known";
  url: string | null;
  journalNo: number | null;
  journalDate: string | null;
  image: string | null;
  match: MatchKind;
  /** Against the business classes asked about: same = the primary one, adjacent = a related one. */
  classMatch: ClassMatch;
  risk: "red" | "amber";
};

/** Where a mark's class sits against the classes asked about (the first is the business's own). */
function classMatchOf(markClass: number | null, classes: number[]): ClassMatch {
  if (!classes.length) return null;
  if (markClass === classes[0]) return "same";
  return markClass !== null && classes.includes(markClass) ? "adjacent" : "other";
}

// Registered marks whose protection has lapsed but can still be restored or renewed.
const GRACE_STATUS = /expired|renewal|restor|grace/i;

/**
 * Red means a conflict a person should treat as blocking; amber means look at it.
 *
 * Rule 8A bites on the same word in the SAME class, so a same-brand mark is red only when its
 * class is the business's own. A match in an adjacent or unrelated class is amber, as is a
 * lapsed-but-restorable mark. With no class given we cannot say which class is meant, so only
 * the identical full name stays red; a same-brand hit is amber.
 */
function riskOf(kind: MatchKind, classMatch: ClassMatch, status?: string | null): "red" | "amber" {
  if (status && GRACE_STATUS.test(status)) return "amber";
  if (kind === "exact") return classMatch === "adjacent" || classMatch === "other" ? "amber" : "red";
  if (kind === "same-brand") return classMatch === "same" ? "red" : "amber";
  return "amber";
}

const CLASS_ORDER = { same: 0, adjacent: 1, other: 2 } as const;
const MAX_RESULTS = 25;
// Pull more than we show: sound-alikes are filtered in code afterwards.
const CANDIDATES = 200;
// A phonetic key this short is mostly consonant noise ("kt" matches half the language).
const MIN_PHONETIC_LEN = 3;
// Trigram similarity needs a few letters to compare; below this it is noise.
const MIN_FUZZY_LEN = 6;
const FUZZY_AT = 0.55;
// Shorter than this and "contains" / "starts with" match far too widely to mean anything.
const MIN_PARTIAL_LEN = 4;

const DISCLAIMER =
  "Preliminary screening of trade marks advertised in the IP India Trade Marks Journal issues loaded, and of IP India's " +
  "published list of well-known marks (some of which the list shows only as logos, so they are matched by owner name). " +
  "It does not cover pending, refused or abandoned applications, marks advertised in other issues, logo-only marks, " +
  "or unregistered marks, and does not guarantee approval by the Registrar of Companies or freedom " +
  "from third-party trade mark claims.";

const TRADEMARX_NOTE =
  " Registered marks were also checked against TradeMarx's copy of the IP India register as published; " +
  "it can lag the register and its status field is often blank.";

/**
 * Trade marks that conflict with a proposed company name.
 *
 * Rule 8A of the Companies (Incorporation) Rules treats a name as undesirable when
 * it contains a word that is a registered or applied-for trade mark in the same
 * class. The check tests the whole name, its distinctive head, its sound, and each
 * distinctive word on its own ("Tech Mahindra" is also tried as "mahindra").
 */
export async function findTrademarkMatches(name: string, classes: number[] = []): Promise<TmMatch[]> {
  const k = keysForName(name);
  if (!k.core) return [];

  const phon = [...new Set([k.phonetic, phoneticKey(k.stem)])].filter((p) => p.length >= MIN_PHONETIC_LEN);
  // One entry per way a mark can relate to the name. Each is both a CASE arm (to rank the row)
  // and a WHERE term (so the planner can use an index instead of scanning every mark).
  const tiers: { kind: MatchKind; cond: ReturnType<typeof sql> }[] = [
    { kind: "exact", cond: sql`mark_norm = ${k.core}` },
  ];
  // The distinctive head is the brand: "Flipkart Solutions" and "Flipkart" are one brand.
  if (k.stem.length >= 3) tiers.push({ kind: "same-brand", cond: sql`mark_norm = ${k.stem}` });
  if (phon.length) {
    tiers.push({ kind: "sounds-like", cond: sql`mark_phonetic IN (${sql.join(phon.map((p) => sql`${p}`), sql`, `)})` });
  }
  // A one-letter slip or misspelling in the proposed name or the stored mark ("Torann" for
  // "Toran"). Trigram similarity survives that where an exact key cannot. `%` lets the
  // trigram index prefilter; the explicit similarity() is the real cut-off. Names this short
  // share too few trigrams to compare, so they are left to the exact tiers.
  // Tried on the distinctive head as well as the whole name: "Cane Delight Foods" is "canedelight".
  const fuzzyKeys = [...new Set([k.core, k.stem])].filter((x) => x.length >= MIN_FUZZY_LEN);
  if (fuzzyKeys.length) {
    tiers.push({
      kind: "looks-like",
      cond: sql`(${sql.join(
        fuzzyKeys.map((x) => sql`(mark_norm % ${x} AND similarity(mark_norm, ${x}) >= ${FUZZY_AT})`),
        sql` OR `,
      )})`,
    });
  }
  // The company-name rules fall back to the first word as the stem, so this is a weaker tie
  // than the whole brand matching.
  if (k.stem.length >= 3) tiers.push({ kind: "shares-first-word", cond: sql`mark_stem = ${k.stem}` });
  if (k.stem.length >= MIN_PARTIAL_LEN) tiers.push({ kind: "starts-with", cond: sql`mark_norm LIKE ${k.stem + "%"}` });
  for (const w of k.words.filter((w) => w.length >= MIN_PARTIAL_LEN + 1)) {
    tiers.push({ kind: "contains-word", cond: sql`mark_norm LIKE ${"%" + w + "%"}` });
  }

  const arms = tiers.map((t) => sql`WHEN ${t.cond} THEN ${RANK[t.kind]}`);
  const anyTier = sql.join(tiers.map((t) => t.cond), sql` OR `);

  const rows = await db.execute(sql`
    SELECT * FROM (
      SELECT application_no, journal_no, journal_date, class_no, proprietor, mark_text, mark_norm, mark_kind,
             mark_read_by, image_file,
             CASE ${sql.join(arms, sql` `)} ELSE NULL END AS rank
        FROM trademarks
       WHERE mark_norm IS NOT NULL AND (${anyTier})
    ) m
    ORDER BY rank, ${classes.length ? sql`CASE WHEN class_no = ${classes[0]} THEN 0 WHEN class_no IN (${sql.join(classes.map((c) => sql`${c}`), sql`, `)}) THEN 1 ELSE 2 END,` : sql``} length(mark_text), application_no
    LIMIT ${CANDIDATES}
  `);

  // A sound-alike key is coarse, so on short names it pairs strangers ("Acme" / "Hukmi").
  // Keep a sound-alike only when the spellings are also within a couple of edits.
  const near = (norm: string) => {
    const cap = Math.max(1, Math.ceil(Math.max(norm.length, k.stem.length) * 0.34));
    return Math.min(editDistance(norm, k.core), editDistance(norm, k.stem)) <= cap;
  };

  return rows.rows
    .filter((r: any) => Number(r.rank) !== RANK["sounds-like"] || near(String(r.mark_norm)))
    .slice(0, MAX_RESULTS)
    .map((r: any): TmMatch => {
    const kind = KINDS[Number(r.rank)];
    const classMatch = classMatchOf(r.class_no === null ? null : Number(r.class_no), classes);
    return {
      applicationNo: r.application_no as string,
      mark: r.mark_text as string,
      markKind: r.mark_kind as string,
      readBy: r.mark_read_by as string | null,
      class: r.class_no as number,
      proprietor: r.proprietor as string,
      status: "Advertised",
      source: "journal" as "journal" | "trademarx" | "journal+trademarx",
      url: null as string | null,
      journalNo: r.journal_no as number | null,
      journalDate: r.journal_date ? new Date(r.journal_date).toISOString().slice(0, 10) : null,
      image: r.image_file as string | null,
      match: kind,
      classMatch,
      // A caution for a person to look at, never a verdict (see riskOf).
      risk: riskOf(kind, classMatch, "Advertised"),
    };
    });
}

// ---- Well-known marks -----------------------------------------------------------------------
// IP India's list of well-known marks (table well_known_marks). A well-known mark is protected in
// EVERY class, so a name that is, or contains, one is high risk whatever the business does.

type WkRow = { serial: number; markText: string; markNorm: string; markSource: string; proprietor: string | null; determinedBy: string | null; listAsOf: string | null };
let wkCache: { at: number; rows: WkRow[] } | null = null;
const WK_TTL_MS = 10 * 60 * 1000;

async function loadWellKnown(): Promise<WkRow[]> {
  if (wkCache && Date.now() - wkCache.at < WK_TTL_MS) return wkCache.rows;
  const res = await db.execute(sql`SELECT serial, mark_text, mark_norm, mark_source, proprietor, determined_by, list_as_of FROM well_known_marks`);
  const rows = res.rows.map((r: any) => ({
    serial: Number(r.serial),
    markText: String(r.mark_text),
    markNorm: String(r.mark_norm),
    markSource: String(r.mark_source),
    proprietor: r.proprietor as string | null,
    determinedBy: r.determined_by as string | null,
    listAsOf: r.list_as_of ? new Date(r.list_as_of).toISOString().slice(0, 10) : null,
  }));
  wkCache = { at: Date.now(), rows };
  return rows;
}

// A short word is a poor fingerprint: SUN or MARS inside a name proves little, so below this a
// well-known mark found inside a name is a caution rather than a red.
const WK_CONTAINS_RED_LEN = 5;

// Words that appear in company names of every industry. Sharing one with a well-known mark's
// OWNER proves nothing ("Sun Solar Energy" and "Suzlon Energy"), so they never trigger the owner caution.
const OWNER_GENERIC = new Set([
  "energy", "power", "petroleum", "corporation", "laboratories", "laboratorie", "pharma", "pharmaceuticals", "pharmaceutical",
  "industries", "industry", "international", "finance", "financial", "bank", "motors", "motor", "foods", "food", "steel",
  "cement", "textiles", "textile", "holdings", "enterprises", "limited", "company", "group", "india", "indian", "global",
  "services", "solutions", "technologies", "technology", "systems", "products", "chemicals", "electric", "electricals",
  "automobiles", "airlines", "life", "insurance", "capital", "ventures", "trading", "retail", "healthcare", "health",
]);

/** Well-known marks the proposed name is, contains or resembles. Never throws. */
async function findWellKnownMatches(name: string): Promise<TmMatch[]> {
  let rows: WkRow[];
  try {
    rows = await loadWellKnown();
  } catch {
    return []; // table not there yet (migration pending): carry on without it
  }
  const k = keysForName(name);
  const words = brandPhrase(name).split(" ").filter(Boolean);
  const wordSet = new Set(words.map(markNorm));
  const out: TmMatch[] = [];
  const seen = new Set<string>();

  for (const r of rows) {
    const n = r.markNorm;
    let kind: MatchKind | null = null;
    let risk: "red" | "amber" = "amber";

    if (r.markSource === "owner") {
      // The list shows this mark only as a logo, so all we know is who owns it. Sharing the owner's
      // distinctive word is worth a caution, never a verdict.
      const ownerWords = r.markText.toLowerCase().split(" ").map(markNorm).filter((w) => w.length >= 5 && !SKIP_WORDS.has(w) && !OWNER_GENERIC.has(w));
      if (n === k.core || ownerWords.some((w) => wordSet.has(w))) kind = n === k.core ? "exact" : "shares-first-word";
    } else if (n === k.core) {
      kind = "exact";
      risk = "red";
    } else if (n === k.stem) {
      kind = "same-brand";
      risk = "red";
    } else if (n.length >= 4 && (wordSet.has(n) || (n.length >= 6 && k.core.includes(n)))) {
      kind = "contains-word";
      risk = n.length >= WK_CONTAINS_RED_LEN ? "red" : "amber";
    } else if (n.length >= MIN_FUZZY_LEN && editDistance(n, k.stem) <= 1) {
      kind = "looks-like";
    } else if (n.length >= 5 && phoneticKey(n) === k.phonetic && editDistance(n, k.stem) <= 2) {
      kind = "sounds-like";
    }
    if (!kind) continue;

    // The same owner can appear under several serials; one caution per owner is enough.
    const key = r.markSource === "owner" ? `owner-${n}` : `${r.serial}-${n}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      applicationNo: `WK-${r.serial}`,
      mark: r.markSource === "owner" ? `${r.markText} (well-known marks)` : r.markText,
      markKind: "word",
      readBy: null,
      class: null,
      proprietor: r.proprietor,
      status: r.listAsOf ? `Well-known mark (IP India list, ${r.listAsOf})` : "Well-known mark",
      source: "well-known",
      url: null,
      journalNo: null,
      journalDate: null,
      image: null,
      match: kind,
      classMatch: null,
      risk,
    });
  }
  return out;
}

// Marks that no longer stand in the way of a name (the spec's "ignore" statuses).
const DEAD_STATUS = /abandon|withdraw|refus|remov/i;
// Legal-form words that are not part of the brand when searching a mark register.
const LEGAL_WORDS_SET = new Set(["private", "limited", "pvt", "ltd", "llp", "opc", "public", "company", "llc", "inc"]);

/** The proposed name as a phrase, minus its legal form: "Tech Mahindra Pvt Ltd" -> "tech mahindra". */
function brandPhrase(name: string): string {
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !LEGAL_WORDS_SET.has(w))
    .join(" ");
}

/** How a mark someone else returned relates to the proposed name, or null if it does not. */
function classifyMark(markName: string, k: QueryKeys): MatchKind | null {
  const n = markNorm(markName);
  if (!n) return null;
  if (n === k.core) return "exact";
  if (k.stem.length >= 3 && n === k.stem) return "same-brand";

  const cap = (len: number) => Math.max(1, Math.ceil(len * 0.34));
  const dist = Math.min(editDistance(n, k.core), editDistance(n, k.stem));
  const phon = phoneticKey(n);
  const sounds = [k.phonetic, phoneticKey(k.stem)].includes(phon) && phon.length >= MIN_PHONETIC_LEN;
  if (sounds && dist <= cap(Math.max(n.length, k.stem.length))) return "sounds-like";
  if (Math.max(n.length, k.stem.length) >= MIN_FUZZY_LEN && dist <= Math.max(1, Math.floor(Math.max(n.length, k.stem.length) * 0.2))) {
    return "looks-like";
  }
  if (k.stem.length >= MIN_PARTIAL_LEN && n.startsWith(k.stem)) return "starts-with";
  if (k.words.some((w) => w.length > MIN_PARTIAL_LEN && n.includes(w))) return "contains-word";
  return null;
}

/**
 * Matches from TradeMarx, a mirror of the IP India register with registered marks and their
 * current status, which the journal data lacks. Costs up to three of the key's 200 daily requests
 * (cached 24h), so it is only used for the final check, never for as-you-type suggestions.
 */
async function findTradeMarxMatches(name: string, classes: number[] = []) {
  const k = keysForName(name);
  const phrase = brandPhrase(name);
  // Three ways to find the same mark, cheapest first in value: the whole brand ("tech mahindra"),
  // the brand without generic words ("cane delight" for "Cane Delight Foods"), and its first
  // distinctive word alone ("mahindra" finds the shorter mark a phrase search would not return).
  const distinctive = phrase.split(" ").filter((w) => w && !SKIP_WORDS.has(w));
  const words = [...new Set([phrase, distinctive.join(" "), distinctive[0] ?? ""].filter((q) => q.length >= 2))];
  // Marks in the business's own class matter most and a phrase search is capped at 20 rows, so
  // with a class known the brand is asked for inside that class first, then across all classes.
  const primary = classes[0];
  const jobs: { q: string; classNo?: number }[] = [
    ...(primary ? [{ q: words[0], classNo: primary }] : []),
    ...words.map((q) => ({ q })),
  ].slice(0, 3);

  let answered = false;
  let cached = true;
  const seen = new Map<string, TmMatch>();
  function toMatch(row: TmxRow, kind: MatchKind): TmMatch {
    const rowClass = Number(row.tmClass) || null;
    const classMatch = classMatchOf(rowClass, classes);
    return {
      applicationNo: row.applicationNo,
      mark: row.name as string,
      markKind: row.imgUrl ? "image" : "word",
      readBy: null as string | null,
      class: rowClass as number | null,
      proprietor: row.proprietorName,
      status: row.trademarkStatus ?? "Unknown",
      source: "trademarx" as "journal" | "trademarx" | "journal+trademarx",
      url: row.url as string | null,
      journalNo: null as number | null,
      journalDate: null as string | null,
      image: row.imgUrl,
      match: kind,
      classMatch,
      risk: riskOf(kind, classMatch, row.trademarkStatus),
    };
  }

  for (const { q, classNo } of jobs) {
    const result = await searchTrademarx(q, classNo);
    if (!result) continue;
    answered = true;
    cached = cached && result.cached;
    for (const row of result.rows) {
      if (!row.name || (row.trademarkStatus && DEAD_STATUS.test(row.trademarkStatus))) continue;
      const kind = classifyMark(row.name, k);
      if (kind && !seen.has(row.applicationNo)) seen.set(row.applicationNo, toMatch(row, kind));
    }
  }
  return { matches: [...seen.values()], answered, cached };
}

/** GET /api/trademarks/search?q=<proposed name>[&class=<1-45>][&deep=1] */
export async function searchTrademarks(req: Request, res: Response) {
  const q = String(req.query.q ?? "").trim();
  if (q.length < 2) return res.status(400).json({ error: "Enter at least 2 characters." });
  // `classes` is the business's Nice classes, its own first then the related ones ("5,35,42,44").
  // A single `class` still works. Anything outside 1-45 is rejected rather than ignored.
  const rawClasses = String(req.query.classes ?? req.query.class ?? "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  const classes = [...new Set(rawClasses.map(Number))];
  if (classes.some((c) => !Number.isInteger(c) || c < 1 || c > 45) || classes.length > 8) {
    return res.status(400).json({ error: "classes must be up to 8 numbers between 1 and 45." });
  }

  try {
    const journalMatches = await findTrademarkMatches(q, classes);
    let matches: TmMatch[] = journalMatches;

    // The final check also asks TradeMarx (registered marks and their status). Left off for
    // as-you-type searches so a keystroke never spends the daily quota.
    const deep = req.query.deep === "1" || req.query.deep === "true";
    const tmx = { enabled: trademarxEnabled(), used: false, cached: false, remainingToday: trademarxRemaining() };
    if (deep && tmx.enabled) {
      const t = await findTradeMarxMatches(q, classes);
      tmx.used = t.answered;
      tmx.cached = t.answered && t.cached;
      tmx.remainingToday = trademarxRemaining();

      // One mark can be in both: keep TradeMarx's fuller record and the journal's picture.
      const byApp = new Map(journalMatches.map((m) => [m.applicationNo, m]));
      const merged = t.matches.map((m) => {
        const j = byApp.get(m.applicationNo);
        if (!j) return m;
        byApp.delete(m.applicationNo);
        return { ...m, source: "journal+trademarx" as const, image: j.image, journalNo: j.journalNo, journalDate: j.journalDate };
      });
      matches = [...merged, ...byApp.values()]
        .sort((a, b) => RANK[a.match] - RANK[b.match] || CLASS_ORDER[a.classMatch ?? "other"] - CLASS_ORDER[b.classMatch ?? "other"])
        .slice(0, MAX_RESULTS);
    }

    // Well-known marks are checked on every search (a local table, so free) and are protected in
    // every class, so they ignore the business class and sort to the top.
    const wellKnown = await findWellKnownMatches(q);
    matches = [...wellKnown, ...matches]
      .sort(
        (a, b) =>
          Number(b.risk === "red") - Number(a.risk === "red") ||
          RANK[a.match] - RANK[b.match] ||
          CLASS_ORDER[a.classMatch ?? "other"] - CLASS_ORDER[b.classMatch ?? "other"],
      )
      .slice(0, MAX_RESULTS);

    const cov = await db.execute(sql`
      SELECT count(*)::int AS records,
             count(mark_norm)::int AS searchable,
             count(DISTINCT journal_no)::int AS journals,
             max(journal_date) AS latest
        FROM trademarks`);
    const c: any = cov.rows[0];
    const risk = matches.some((m) => m.risk === "red") ? "red" : matches.length ? "amber" : "green";
    const latest = c.latest ? new Date(c.latest).toISOString().slice(0, 10) : null;
    // Audit trail (see trademarkSearchLog). A logging failure must never fail the search.
    db.insert(trademarkSearchLog)
      .values({
        query: q.slice(0, 200),
        classes: classes.join(","),
        risk,
        matchCount: matches.length,
        registeredMarksChecked: tmx.used,
        journalDataAsOf: latest,
      })
      .catch((e) => console.warn("Trademark audit log failed:", (e as Error).message));

    return res.json({
      query: q,
      classes,
      checkedAt: new Date().toISOString(),
      risk,
      matches,
      coverage: {
        records: c.records,
        searchable: c.searchable,
        journals: c.journals,
        latestJournalDate: latest,
        trademarx: tmx,
      },
      disclaimer: tmx.used ? DISCLAIMER + TRADEMARX_NOTE : DISCLAIMER,
    });
  } catch (err) {
    console.error("Trademark search error:", err);
    return res.status(500).json({ error: "Trade mark search is unavailable right now." });
  }
}
