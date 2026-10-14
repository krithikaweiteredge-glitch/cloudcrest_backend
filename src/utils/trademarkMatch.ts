import { coreKey, distinctiveStem } from "../controllers/mcaController.js";

/**
 * Match keys for trade-mark screening. The loader stores them for each mark and the
 * search derives them for the proposed name, so both sides come from this one file.
 *
 *   norm      the words glued together, lowercase letters/digits of ANY script
 *             ("Global Toy Shop" -> "globaltoyshop"; a Devanagari mark keeps its letters)
 *   stem      the distinctive head, legal and descriptive tail words dropped, using the
 *             same rules the company-name check uses ("Acme Tech Solutions LLP" -> "acme")
 *   phonetic  a sound-alike key for Latin-script text, tuned for Indian spellings, so
 *             "Mahindra" and "Mahendra" meet ("mndr")
 *
 * The phonetic key is deliberately coarse. It will pair some names that merely share
 * consonants, which is acceptable for an amber "may sound alike" flag and not for an
 * automatic rejection.
 */

/** Letters, combining marks and digits of any script, lowercased, nothing else. */
export function markNorm(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]/gu, "");
}

/** Sound-alike key for Latin-script text; empty when there is none to speak of. */
export function phoneticKey(text: string): string {
  let t = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (!t) return "";

  t = t
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/q/g, "k")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/z/g, "s")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    // Aspirates and "sh"/"ch": the h adds nothing a listener keys on (Dhiraj/Diraj, Mahindra/Maindra).
    .replace(/h/g, "")
    // Repeated letters ("Kumaar", "Mohammad") collapse.
    .replace(/(.)\1+/g, "$1");

  // Vowels are where Indian spellings drift (Mahindra/Mahendra, Bhootia/Bhootiya), so they
  // all read as one vowel; the consonants carry the identity.
  return t.replace(/[aeiouy]/g, "a").replace(/(.)\1+/g, "$1");
}

export type MarkKeys = { norm: string; stem: string; phonetic: string };

/** Keys for a stored mark. `stem` falls back to the whole key for non-Latin text. */
export function keysForMark(text: string | null | undefined): MarkKeys | null {
  const t = (text ?? "").trim();
  if (!t) return null;
  const norm = markNorm(t);
  if (!norm) return null;
  const stem = distinctiveStem(t) || norm;
  return { norm: norm.slice(0, 255), stem: stem.slice(0, 255), phonetic: phoneticKey(norm).slice(0, 255) };
}

export type QueryKeys = MarkKeys & {
  /** Whole name minus the legal suffix ("Acme Tech Pvt Ltd" -> "acmetech"). */
  core: string;
  /** Each distinctive word on its own, so "Tech Mahindra" is also tested as "mahindra". */
  words: string[];
};

export const SKIP_WORDS = new Set([
  "the", "and", "tech", "technologies", "technology", "solutions", "solution", "enterprises", "enterprise",
  "services", "service", "industries", "industry", "systems", "system", "global", "international", "group",
  "private", "limited", "public", "india", "indian", "company", "pvt", "ltd", "llp",
  // Words so common in marks and company names that a hit on them alone means nothing.
  "food", "foods", "fashion", "fashions", "products", "product", "trading", "traders", "exports", "export",
  "mart", "store", "stores", "shop", "home", "homes", "ventures", "brands", "brand", "retail", "impex",
  "enterprise", "industries", "creations", "collection", "collections", "design", "designs", "world",
]);

/** Keys for a proposed company name. */
export function keysForName(name: string): QueryKeys {
  const core = coreKey(name);
  const stem = distinctiveStem(name) || core;
  const words = [
    ...new Set(
      name
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && !SKIP_WORDS.has(w)),
    ),
  ];
  return { norm: core, core, stem, phonetic: phoneticKey(core), words };
}

/** Plain edit distance, to throw out sound-alike pairs that only coincide on a short key. */
export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}
