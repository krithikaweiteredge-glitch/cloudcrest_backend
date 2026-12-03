import { and, asc, eq, isNotNull, or } from "drizzle-orm";
import { db } from "../config/db.js";
import { documentTypes, serviceCategories, serviceSubcategories, services, trademarkActivities } from "../models/schema.js";

/**
 * Facts for the FoundersKite Assistant, looked up in the live catalog.
 *
 * The self-trained model is good at FoundersKite's tone but invents fees and forms when it
 * answers from memory (training run 1: DIN quoted at ₹1,999 instead of ₹1,179). So every chat
 * request looks up the services the question is about and hands the model their real fees,
 * documents, forms and eligibility from the database: the same data the service pages show.
 */

// Short names of the 45 Nice classes, matching the trade mark check in the frontend
// (frontend/src/components/trademark-screening.tsx). Index 0 = Class 1.
const CLASS_NAMES = [
  "Chemicals", "Paints & coatings", "Cosmetics & cleaning", "Oils & fuels", "Pharmaceuticals", "Metals", "Machines",
  "Hand tools", "Electronics & software", "Medical devices", "Lighting & heating", "Vehicles", "Firearms", "Jewellery",
  "Musical instruments", "Paper & stationery", "Rubber & plastics", "Leather goods", "Building materials", "Furniture",
  "Household utensils", "Ropes & tents", "Yarns & threads", "Textiles", "Clothing & footwear", "Lace & embroidery",
  "Floor coverings", "Games & toys", "Meat, dairy & preserved food", "Coffee, tea, bakery & spices",
  "Agricultural produce", "Beverages", "Alcoholic drinks", "Tobacco", "Advertising & business", "Insurance & finance",
  "Construction & repair", "Telecommunications", "Transport & travel", "Material treatment", "Education & entertainment",
  "IT & scientific services", "Food & hospitality", "Medical, beauty & farming services", "Legal & security services",
];
const className = (n: number) => `Class ${n}${CLASS_NAMES[n - 1] ? ` (${CLASS_NAMES[n - 1]})` : ""}`;

const STOP = new Set([
  "a", "an", "the", "is", "are", "am", "i", "me", "my", "we", "our", "you", "your", "to", "of", "for", "in", "on", "and",
  "or", "what", "which", "how", "much", "many", "do", "does", "did", "can", "could", "should", "would", "will", "need",
  "needed", "required", "want", "get", "it", "this", "that", "with", "about", "please", "tell", "know", "there", "any",
  "be", "if", "from", "by", "as", "at", "so", "have", "has", "cost", "fee", "fees", "price", "charges", "documents",
  "document", "apply", "register", "registration", "who", "eligible", "eligibility", "form", "time", "take", "long",
]);
// Ways customers write things that the catalog spells differently.
const SYNONYMS: Record<string, string[]> = {
  pvt: ["private"], ltd: ["limited"], "pvt.": ["private"], co: ["company"], firm: ["partnership"],
  trademark: ["trade", "mark"], trademarks: ["trade", "mark"], tm: ["trade", "mark"],
  startup: ["dpiit", "startup"], "start-up": ["dpiit", "startup"], ngo: ["section", "trust", "society"],
  close: ["closure"], closing: ["closure"], shut: ["closure"], wind: ["closure"], strike: ["closure"],
  convert: ["conversion"], converting: ["conversion"], import: ["iec"], export: ["iec"], digital: ["dsc"],
  signature: ["dsc"], director: ["din"], "80g": ["354"], "12a": ["332"], "80iac": ["140"], "15g": ["declaration"],
  "15h": ["declaration"],
  // Everyday business words, so the trade mark activity list (food, clothing...) can be found.
  bakery: ["food"], cake: ["food"], cakes: ["food"], sweets: ["food"], snacks: ["food"], pickles: ["food"],
  cafe: ["restaurants"], restaurant: ["restaurants"], hotel: ["hospitality"], cloud: ["restaurants"],
  app: ["software"], saas: ["software"], website: ["software"], boutique: ["clothing"], garments: ["clothing"],
  salon: ["cosmetics"], spa: ["cosmetics"], clinic: ["healthcare"], hospital: ["healthcare"], school: ["education"],
  coaching: ["education"], tuition: ["education"], courier: ["logistics"], travel: ["logistics"], shop: ["retail"],
  store: ["retail"], ecommerce: ["e-commerce"], online: ["e-commerce"],
};

// Closure and conversion services share most of their words with the entity they close or
// convert ("Closure of Pvt Ltd Company"), so they only count when the question is about that.
const CLOSING = /\b(clos\w*|shut\w*|wind\w*|strike|struck|dissol\w*|cancel\w*|surrender\w*)\b/i;
const CONVERTING = /\b(conver\w*|change\s+(from|to|into)|switch\w*|upgrad\w*)\b/i;

const words = (s: string) =>
  s.toLowerCase().replace(/[()]/g, " ").split(/[^a-z0-9.+-]+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, "")).filter(Boolean);

function queryTerms(question: string): Set<string> {
  const out = new Set<string>();
  for (const w of words(question)) {
    if (STOP.has(w)) continue;
    out.add(w);
    for (const s of SYNONYMS[w] ?? []) out.add(s);
    if (w.endsWith("s") && w.length > 4) out.add(w.slice(0, -1));
  }
  return out;
}

type CatalogEntry = {
  id: number;
  slug: string;
  name: string;
  terms: Set<string>;
  shortTitle: string | null;
  authority: string | null;
  formNo: string | null;
  whoCanApply: string | null;
  timelineDays: string | null;
  validity: string | null;
  professionalFee: number;
  govtFee: number;
  gstPercent: number;
  feeLines: { label: string; amount: number }[];
  wizardRules: Record<string, unknown> | null;
  comingSoon: boolean;
  /** The page a customer opens for this service. Wizard variants live on their parent's page. */
  pageSlug: string;
};

let cache: { at: number; entries: CatalogEntry[] } | null = null;
const CACHE_MS = 5 * 60 * 1000;

function parseJson<T>(s: string | null, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

/**
 * Customer-visible services, plus the wizard variants (company-pvt, gst-regular...). Those are
 * inactive as standalone rows but carry the real rules a wizard applies, so they are facts too.
 * Cached briefly: the catalog changes rarely.
 */
async function loadCatalog(): Promise<CatalogEntry[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.entries;
  const rows = await db
    .select({
      s: {
        id: services.id, slug: services.slug, name: services.name, shortTitle: services.shortTitle,
        authority: services.authority, formNo: services.formNo, whoCanApply: services.whoCanApply,
        timelineDays: services.timelineDays, validity: services.validity, professionalFee: services.professionalFee,
        govtFee: services.govtFee, gstPercent: services.gstPercent, feeLines: services.feeLines,
        wizardRules: services.wizardRules, active: services.active,
      },
      comingSoon: serviceCategories.comingSoon,
    })
    .from(services)
    .innerJoin(serviceSubcategories, eq(serviceSubcategories.id, services.subcategoryId))
    .innerJoin(serviceCategories, eq(serviceCategories.id, serviceSubcategories.categoryId))
    .where(and(or(eq(services.active, true), isNotNull(services.wizardRules)), isNotNull(services.slug)));

  const activeSlugs = new Set(rows.filter((r) => r.s.active).map((r) => r.s.slug!));
  const entries = rows.map(({ s, comingSoon }): CatalogEntry => {
    const terms = new Set([
      ...words(s.name),
      ...words(s.shortTitle ?? ""),
      ...words((s.slug ?? "").replace(/[-_]/g, " ")),
      ...words(s.authority ?? ""),
      ...words(s.formNo ?? ""),
    ]);
    const lines = parseJson<{ label?: unknown; amount?: unknown }[]>(s.feeLines, [])
      .filter((l) => l && typeof l.label === "string")
      .map((l) => ({ label: String(l.label), amount: Number(l.amount) || 0 }));
    return {
      id: s.id,
      slug: s.slug!,
      name: s.name,
      terms,
      shortTitle: s.shortTitle,
      authority: s.authority,
      formNo: s.formNo,
      whoCanApply: s.whoCanApply,
      timelineDays: s.timelineDays,
      validity: s.validity,
      professionalFee: Number(s.professionalFee) || 0,
      govtFee: Number(s.govtFee) || 0,
      gstPercent: Number(s.gstPercent) || 0,
      feeLines: lines,
      wizardRules: parseJson<Record<string, unknown> | null>(s.wizardRules, null),
      comingSoon,
      pageSlug: s.active ? s.slug! : [...activeSlugs].find((p) => s.slug!.startsWith(p + "-")) ?? s.slug!,
    };
  });
  cache = { at: Date.now(), entries };
  return entries;
}

/** Services the question is about, best first. Scores shared words; acronyms like "DIN" weigh more. */
function rank(question: string, entries: CatalogEntry[], max = 3): CatalogEntry[] {
  const q = queryTerms(question);
  if (!q.size) return [];
  const closing = CLOSING.test(question);
  const converting = CONVERTING.test(question);
  const scored = entries
    .filter((e) => (closing || !e.slug.startsWith("closure")) && (converting || !e.slug.startsWith("conversion")))
    .map((e) => {
      let score = 0;
      for (const t of q) {
        if (!e.terms.has(t)) continue;
        // Short all-letter codes (din, iec, gst, llp, opc...) identify a service on their own.
        score += t.length <= 5 && /^[a-z0-9]+$/.test(t) && e.shortTitle?.toLowerCase().includes(t) ? 3 : 1;
      }
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.e.name.length - b.e.name.length);
  if (!scored.length) return [];
  const best = scored[0].score;
  return scored.filter((x) => x.score >= Math.max(1, best * 0.6)).slice(0, max).map((x) => x.e);
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function feeText(e: CatalogEntry): string {
  const lines = e.feeLines.length
    ? e.feeLines
    : [
        { label: "Professional fee", amount: e.professionalFee },
        ...(e.gstPercent ? [{ label: `GST @ ${e.gstPercent}%`, amount: Math.round((e.professionalFee * e.gstPercent) / 100) }] : []),
        ...(e.govtFee ? [{ label: "Government fee", amount: e.govtFee }] : []),
      ];
  const total = lines.reduce((t, l) => t + l.amount, 0);
  const parts = lines.filter((l) => l.amount).map((l) => `${l.label} ${inr(l.amount)}`).join("; ");
  // Incorporation wizards add statutory fees and stamp duty that depend on capital and state.
  const variable = e.wizardRules || /^(company|llp)-/.test(e.slug)
    ? " Government fees and stamp duty depend on the state and capital; the application wizard calculates them before payment."
    : "";
  return total ? `${parts}. Total ${inr(total)}.${variable}` : `Not listed.${variable}`;
}

export type FactSource = { name: string; slug: string };

/**
 * The facts block for one chat request, and the services it came from (shown to the customer as
 * links). `showFees` is false for anyone not signed in, mirroring the service pages.
 */
export async function lookupFacts(question: string, opts: { showFees: boolean }): Promise<{ facts: string; sources: FactSource[] }> {
  const catalog = await loadCatalog();
  const matched = rank(question, catalog);
  const blocks: string[] = [];

  if (matched.length) {
    const docs = await db
      .select({ serviceId: documentTypes.serviceId, name: documentTypes.name, mandatory: documentTypes.mandatory })
      .from(documentTypes)
      .orderBy(asc(documentTypes.id));
    for (const e of matched) {
      const own = docs.filter((d) => d.serviceId === e.id);
      const lines = [`SERVICE: ${e.name}`];
      if (e.comingSoon) lines.push("Status: coming soon on FoundersKite (cannot be applied for yet).");
      if (e.authority || e.formNo) lines.push(`Authority / form: ${[e.authority, e.formNo].filter(Boolean).join(", ")}`);
      lines.push(opts.showFees ? `FoundersKite fee: ${feeText(e)}` : "Fee: shown only to signed-in customers.");
      if (e.timelineDays) lines.push(`Typical time: ${e.timelineDays}`);
      if (e.validity) lines.push(`Validity: ${e.validity}`);
      if (e.wizardRules) {
        const r = e.wizardRules;
        const rule = [
          r.minDirectors != null && `at least ${r.minDirectors} director(s)`,
          r.minShareholders != null && `at least ${r.minShareholders} shareholder(s)`,
          r.requiresNominee ? "a nominee is required" : null,
          r.suffix ? `name ends with "${r.suffix}"` : null,
        ].filter(Boolean);
        if (rule.length) lines.push(`Incorporation rules: ${rule.join("; ")}`);
      }
      if (own.length) lines.push(`Documents: ${own.map((d) => d.name + (d.mandatory ? "" : " (if applicable)")).join("; ")}`);
      if (e.whoCanApply) lines.push(`Who can apply: ${e.whoCanApply.replace(/\s+/g, " ").slice(0, 700)}`);
      lines.push(`Page: /m/${e.pageSlug}`);
      blocks.push(lines.join("\n"));
    }
  }

  // Trade mark classes, when the question is about trade marks or quotes a NIC code.
  if (/\b(trade ?marks?|tm|brand|logo|class(es)?|nice|nic)\b/i.test(question)) {
    const acts = await db.select().from(trademarkActivities).where(eq(trademarkActivities.active, true));
    const q = queryTerms(question);
    const nicCodes = question.match(/\b\d{2,5}\b/g) ?? [];
    const hits = acts.filter((a) => {
      const prefixes = a.nicPrefixes.split(",").map((p) => p.trim()).filter(Boolean);
      if (nicCodes.some((c) => prefixes.some((p) => c.startsWith(p)))) return true;
      return words(a.label).some((w) => w.length > 3 && q.has(w));
    }).slice(0, 3);
    for (const a of hits) {
      const [own, ...related] = a.classes.split(",").map(Number).filter(Boolean);
      blocks.push(
        `TRADE MARK ACTIVITY: ${a.label}\nMain class: ${className(own)}` +
          (related.length ? `\nRelated classes: ${related.map(className).join("; ")}` : "") +
          (a.nicPrefixes ? `\nNIC code prefixes: ${a.nicPrefixes}` : ""),
      );
    }
    const asked = [...question.matchAll(/\bclass\s*(\d{1,2})\b/gi)].map((m) => Number(m[1])).filter((n) => n >= 1 && n <= 45);
    for (const n of [...new Set(asked)]) blocks.push(`TRADE MARK CLASS: ${className(n)}`);
  }

  return {
    facts: blocks.join("\n\n"),
    // One link per page: several wizard variants can share their parent's page.
    sources: [...new Map(matched.map((e) => [e.pageSlug, { name: e.pageSlug === e.slug ? e.name : `${e.name} (${e.pageSlug})`, slug: e.pageSlug }])).values()],
  };
}

/** For tests: drop the cached catalog. */
export function clearFactsCache() {
  cache = null;
}
