import { env } from "../config/env.js";

/**
 * Client for TradeMarx's free Indian trade mark API (https://trademarx.in/developers).
 *
 * It covers what the journal data cannot: registered marks of any age and their current status.
 * It is a third party's mirror of the IP India register on a free tier, so it is used sparingly
 * and never relied on:
 *
 *   - 200 requests a day. Answers are cached for 24h, and the client stops 10 short of the limit
 *     so a burst of searches cannot lock the key out for the rest of the day.
 *   - Any failure (no key, timeout, 429, bad response) returns null and the caller carries on with
 *     the journal data alone.
 *   - The terms ask for a visible attribution link on the registered domain; see the frontend.
 */

const BASE = "https://admin.trademarx.in/api/public/v1/trademarks/search";
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE = 500;
// Stop this many requests short of the daily limit.
const RESERVE = 10;
const TIMEOUT_MS = 8000;

/** One mark as TradeMarx returns it. Everything except applicationNo, tmClass and url may be null. */
export type TmxRow = {
  name: string | null;
  applicationNo: string;
  tmClass: string | null;
  details: string | null;
  trademarkStatus: string | null;
  proprietorName: string | null;
  applicationDate: string | null;
  imgUrl: string | null;
  type: string | null;
  url: string;
};

export type TmxResult = { rows: TmxRow[]; cached: boolean };

const cache = new Map<string, { at: number; rows: TmxRow[] }>();
let remaining: number | null = null;
let resetAtMs = 0;

export const trademarxEnabled = () => !!env.trademarxApiKey;

/** Requests left today as last reported by TradeMarx (null until the first call). */
export const trademarxRemaining = () => remaining;

/**
 * Search TradeMarx for a mark name (a phrase works), optionally within one Nice class.
 * Returns null whenever the lookup could not be made, never throws.
 */
export async function searchTrademarx(query: string, classNo?: number): Promise<TmxResult | null> {
  if (!env.trademarxApiKey) return null;
  const q = query.trim();
  if (q.length < 2) return null;

  const key = `${q.toLowerCase()}|${classNo ?? ""}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { rows: hit.rows, cached: true };

  // Out of budget until the quota resets (midnight IST).
  if (remaining !== null && remaining <= RESERVE && Date.now() < resetAtMs) return null;

  const url = new URL(BASE);
  url.searchParams.set("name", q);
  if (classNo) url.searchParams.set("class", String(classNo));

  try {
    const res = await fetch(url, {
      headers: { "X-API-Key": env.trademarxApiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const left = Number(res.headers.get("x-ratelimit-remaining"));
    if (Number.isFinite(left) && res.headers.has("x-ratelimit-remaining")) remaining = left;
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0) resetAtMs = reset * 1000;

    if (res.status === 429) {
      remaining = 0;
      const wait = Number(res.headers.get("retry-after"));
      if (wait > 0) resetAtMs = Date.now() + wait * 1000;
      return null;
    }
    if (!res.ok) {
      console.warn(`TradeMarx lookup failed: HTTP ${res.status}`);
      return null;
    }

    const body: unknown = await res.json();
    if (!Array.isArray(body)) return null;
    const rows = body as TmxRow[];

    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string); // oldest first
    cache.set(key, { at: Date.now(), rows });
    return { rows, cached: false };
  } catch (err) {
    console.warn("TradeMarx lookup failed:", (err as Error).name);
    return null;
  }
}
