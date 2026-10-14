import { Request, Response } from "express";
import { asc, eq } from "drizzle-orm";
import { db } from "../config/db.js";
import { trademarkActivities } from "../models/schema.js";

/**
 * Business activity -> trade mark classes. Read by the home page's trade mark check (public) and
 * edited by an admin (see trademarkRoutes). The first class of an activity is the business's own;
 * the rest are related. NIC prefixes let a typed NIC code find its activity.
 */

type Body = { label?: unknown; classes?: unknown; nicPrefixes?: unknown; sortOrder?: unknown; active?: unknown };

const toRow = (r: typeof trademarkActivities.$inferSelect) => ({
  id: r.id,
  label: r.label,
  classes: r.classes.split(",").map(Number).filter(Boolean),
  nicPrefixes: r.nicPrefixes.split(",").map((x) => x.trim()).filter(Boolean),
  sortOrder: r.sortOrder,
  active: r.active,
});

/** Accepts "42, 9,35" or [42, 9, 35]; returns the clean comma form, or an error message. */
function parseClasses(v: unknown): { ok: string } | { error: string } {
  const list = (Array.isArray(v) ? v : String(v ?? "").split(","))
    .map((x) => Number(String(x).trim()))
    .filter((x) => !Number.isNaN(x));
  const unique = [...new Set(list)];
  if (unique.length === 0 || unique.length > 8) return { error: "Give between 1 and 8 classes." };
  if (unique.some((c) => !Number.isInteger(c) || c < 1 || c > 45)) return { error: "Classes must be whole numbers from 1 to 45." };
  return { ok: unique.join(",") };
}

/** Accepts "62, 63,5820" or an array; keeps digit prefixes of 2-5 digits. */
function parsePrefixes(v: unknown): { ok: string } | { error: string } {
  const list = (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
  if (list.some((p) => !/^\d{2,5}$/.test(p))) return { error: "NIC prefixes are 2 to 5 digits, separated by commas (for example 62,63,5820)." };
  return { ok: [...new Set(list)].join(",") };
}

function parseBody(b: Body, partial: boolean) {
  const out: Partial<typeof trademarkActivities.$inferInsert> = {};
  if (b.label !== undefined || !partial) {
    const label = String(b.label ?? "").trim();
    if (label.length < 2 || label.length > 120) return { error: "Name the activity (2 to 120 characters)." } as const;
    out.label = label;
  }
  if (b.classes !== undefined || !partial) {
    const c = parseClasses(b.classes);
    if ("error" in c) return c;
    out.classes = c.ok;
  }
  if (b.nicPrefixes !== undefined) {
    const p = parsePrefixes(b.nicPrefixes);
    if ("error" in p) return p;
    out.nicPrefixes = p.ok;
  }
  if (b.sortOrder !== undefined) out.sortOrder = Number(b.sortOrder) || 0;
  if (b.active !== undefined) out.active = !!b.active;
  return { value: out } as const;
}

/** GET /api/trademarks/activities : the active activities, for the home page picker. */
export async function listActivities(_req: Request, res: Response) {
  try {
    const rows = await db.select().from(trademarkActivities).where(eq(trademarkActivities.active, true)).orderBy(asc(trademarkActivities.sortOrder), asc(trademarkActivities.label));
    res.set("Cache-Control", "public, max-age=300");
    return res.json(rows.map(toRow));
  } catch (err) {
    console.error("List activities error:", err);
    return res.status(500).json({ error: "Could not load business activities." });
  }
}

/** GET /api/trademarks/admin/activities : every activity, including switched-off ones. */
export async function adminListActivities(_req: Request, res: Response) {
  try {
    const rows = await db.select().from(trademarkActivities).orderBy(asc(trademarkActivities.sortOrder), asc(trademarkActivities.label));
    return res.json(rows.map(toRow));
  } catch (err) {
    console.error("Admin list activities error:", err);
    return res.status(500).json({ error: "Could not load business activities." });
  }
}

export async function createActivity(req: Request, res: Response) {
  const parsed = parseBody(req.body ?? {}, false);
  if ("error" in parsed) return res.status(400).json({ error: parsed.error });
  try {
    const [row] = await db.insert(trademarkActivities).values(parsed.value as typeof trademarkActivities.$inferInsert).returning();
    return res.status(201).json(toRow(row));
  } catch (err: any) {
    if (String(err?.cause?.code ?? err?.code) === "23505") return res.status(409).json({ error: "An activity with that name already exists." });
    console.error("Create activity error:", err);
    return res.status(500).json({ error: "Could not save the activity." });
  }
}

export async function updateActivity(req: Request, res: Response) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Bad id." });
  const parsed = parseBody(req.body ?? {}, true);
  if ("error" in parsed) return res.status(400).json({ error: parsed.error });
  try {
    const [row] = await db
      .update(trademarkActivities)
      .set({ ...parsed.value, updatedAt: new Date() })
      .where(eq(trademarkActivities.id, id))
      .returning();
    if (!row) return res.status(404).json({ error: "Activity not found." });
    return res.json(toRow(row));
  } catch (err: any) {
    if (String(err?.cause?.code ?? err?.code) === "23505") return res.status(409).json({ error: "An activity with that name already exists." });
    console.error("Update activity error:", err);
    return res.status(500).json({ error: "Could not save the activity." });
  }
}

export async function deleteActivity(req: Request, res: Response) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Bad id." });
  try {
    const rows = await db.delete(trademarkActivities).where(eq(trademarkActivities.id, id)).returning({ id: trademarkActivities.id });
    return rows.length ? res.json({ ok: true }) : res.status(404).json({ error: "Activity not found." });
  } catch (err) {
    console.error("Delete activity error:", err);
    return res.status(500).json({ error: "Could not delete the activity." });
  }
}
