import { Response } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { AuthenticatedRequest } from "../middlewares/authMiddleware.js";
import { lookupFacts } from "../utils/assistantFacts.js";

/**
 * FoundersKite Assistant: chat in the support panel.
 *
 * The model (our own fine-tuned one on Ollama, or any OpenAI-compatible endpoint, see
 * env.assistant) writes the answer, but the facts come from the database: each request looks up
 * the services the question is about and puts their real fees, documents and rules in the
 * prompt, with an instruction to use only those. The model on its own invents fees.
 */

// Same wording the model was trained with (ai-training/generate-training-set.mts), so it
// recognises its role.
const BASE_PROMPT =
  "You are FoundersKite Assistant, the help desk of FoundersKite, an Indian business registration and " +
  "compliance platform. Answer questions about company registration, tax registrations, licences, " +
  "conversions, closures and trade marks in India. Be accurate, short and friendly; use bullet points for " +
  "lists. Quote FoundersKite fees exactly as given and say when government fees are paid separately. " +
  "You do not give final legal opinions: for anything that depends on a client's specific facts, say a " +
  "FoundersKite CA or CS will confirm. Never ask for or repeat PAN, Aadhaar or other ID numbers in chat.";

const RULES =
  "Stay in FoundersKite's domain: registering and running a business in India — company and LLP registration, " +
  "GST and other tax registrations, licences, trade marks, compliance, conversions and closures. Explaining " +
  "these is welcome and expected (what GST is and why it's needed, why register a company, which structure " +
  "fits a situation). But if a question is clearly outside this world — general chit-chat, coding, news, other " +
  "companies, anything unrelated to Indian business registration and compliance — politely decline in one line " +
  "and steer back to what FoundersKite can help with. Do not answer off-topic questions.\n" +
  "Talk like a helpful, friendly expert, not a database. Greet people, chat naturally, ask a short clarifying " +
  "question when a request is vague, and briefly explain concepts in two or three sentences (what an LLP is, " +
  "how GST works, which business structure suits a situation). Keep general knowledge high-level: if you are " +
  "not certain of a number, rate, threshold or date, do NOT state one — say it broadly and suggest a " +
  "FoundersKite CA confirms the exact figure. Better to say less than to state a wrong number.\n" +
  "One strict rule: FoundersKite's own specifics come only from the FACTS below, which are taken from the live " +
  "service catalog. FoundersKite's fees, the documents it asks for, forms, eligibility, incorporation rules and " +
  "trade mark classes must match the FACTS exactly; quote them as written. If the FACTS don't cover one of " +
  "these, or a fee is 'Not listed', don't guess: say a FoundersKite CA will confirm it, or point to the service " +
  "page or a support ticket. Never invent a FoundersKite fee, form number, document or class.\n" +
  "Be brief. Answer only what was asked — the fee, the list of documents, the eligibility, or a two-line " +
  "explanation — and nothing more. Give list items as short labels (e.g. '- PAN of the business'); do NOT " +
  "define or explain each item unless the user asks. Never write multi-section essays with headings. No " +
  "background, no filler, no restating the question. Keep every answer well under 90 words.\n" +
  "Format with Markdown: put each list item on its own line starting with '- ', leave a blank line " +
  "between paragraphs, and use **bold** for the key term in a point. Do not write a list all on one line.";

const bodySchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(2000) }))
    .min(1)
    .max(20),
});

// Personal identifiers are removed before anything reaches the model (or a log).
const MASKS: [RegExp, string][] = [
  [/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[PAN removed]"],
  [/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[Aadhaar removed]"],
  [/(?:\+91[\s-]?)?\b[6-9]\d{9}\b/g, "[phone removed]"],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "[email removed]"],
];
function mask(text: string): { text: string; masked: boolean } {
  let out = text;
  for (const [re, label] of MASKS) out = out.replace(re, label);
  return { text: out, masked: out !== text };
}

/**
 * Small models sometimes loop ("apparatus for ... apparatus for ..."); drop repeated
 * sentences. Line breaks are preserved so the model's markdown (bullet lists, paragraphs)
 * survives for the chat UI to render — an earlier version flattened everything to one line.
 */
function tidy(answer: string): string {
  const seen = new Set<string>();
  const outLines = answer.replace(/\r\n/g, "\n").split("\n").map((line) => {
    // De-dupe within and across lines, sentence by sentence, keeping order and the line's shape.
    const kept = line.split(/(?<=[.!?])\s+/).filter((s) => {
      const key = s.toLowerCase().replace(/\W+/g, " ").trim();
      if (!key) return true; // keep blank lines / bare punctuation that shape the layout
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return kept.join(" ");
  });
  let a = outLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (a.length > 1800) a = a.slice(0, a.lastIndexOf(" ", 1800)) + " …";
  return a;
}

/** GET /api/assistant/status : whether the chat is switched on (the support panel hides it otherwise). */
export function assistantStatus(_req: AuthenticatedRequest, res: Response) {
  return res.json({ enabled: Boolean(env.assistant.baseUrl) });
}

/** POST /api/assistant/chat : { messages: [{ role, content }] } -> { answer, sources, masked } */
export async function assistantChat(req: AuthenticatedRequest, res: Response) {
  if (!env.assistant.baseUrl) {
    return res.status(503).json({ error: "The assistant isn't switched on yet. Please raise a support ticket instead." });
  }
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Please type a question (up to 2,000 characters)." });

  const history = parsed.data.messages.slice(-10).map((m) => {
    const { text, masked } = mask(m.content);
    return { role: m.role, content: text, masked };
  });
  const last = history[history.length - 1];
  if (last.role !== "user") return res.status(400).json({ error: "The last message must be your question." });

  // Look up facts for the question; a short follow-up ("and the fee?") also uses the one before it.
  // The "[PAN removed]" placeholders must not steer the lookup (they would match the PAN service).
  const forLookup = (s: string) => s.replace(/\[(PAN|Aadhaar|phone|email) removed\]/g, " ");
  const userTurns = history.filter((m) => m.role === "user").map((m) => forLookup(m.content));
  const lastQ = userTurns[userTurns.length - 1];
  const query = lastQ.split(/\s+/).filter(Boolean).length < 6 ? userTurns.slice(-2).join(" ") : lastQ;

  try {
    const { facts, sources } = await lookupFacts(query, { showFees: Boolean(req.user) });
    const system = `${BASE_PROMPT}\n\n${RULES}\n\nFACTS:\n${facts || "(No matching service found in the catalog.)"}`;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (env.assistant.apiKey) headers.Authorization = `Bearer ${env.assistant.apiKey}`;
    const r = await fetch(`${env.assistant.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(env.assistant.timeoutMs),
      body: JSON.stringify({
        model: env.assistant.model,
        messages: [{ role: "system", content: system }, ...history.map(({ role, content }) => ({ role, content }))],
        temperature: 0.2,
        max_tokens: 400,
        frequency_penalty: 0.4,
        stream: false,
      }),
    });
    if (!r.ok) {
      console.error("Assistant model error:", r.status);
      return res.status(503).json({ error: "The assistant is busy right now. Please try again, or raise a support ticket." });
    }
    const data: any = await r.json();
    const answer = tidy(String(data?.choices?.[0]?.message?.content ?? ""));
    if (!answer) return res.status(503).json({ error: "The assistant didn't produce an answer. Please try rephrasing." });

    return res.json({ answer, sources, masked: history.some((m) => m.masked) });
  } catch (err: any) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    console.error("Assistant error:", timedOut ? "timeout" : err?.message ?? err);
    return res.status(503).json({
      error: timedOut
        ? "The assistant took too long to answer. Please try again, or raise a support ticket."
        : "The assistant is offline right now. Please raise a support ticket instead.",
    });
  }
}
