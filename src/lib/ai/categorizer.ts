import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptString } from "@/lib/crypto";
import { db } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { accounts, aiSettings, categories, categoryGroups, transactions } from "@/lib/db/schema";
import { loadTransferSettings, recordTransferVerdict } from "@/lib/finance/transfers";
import { cashFlowAccountSql, LIABILITY_CLASSES } from "@/lib/data/reports";
import { forAi } from "./description";
import { runOneAtATime, type Runs } from "./run-again";
import { runAiTransferReview } from "./transfers";
import { FETCH_FAILURE_TEXT, fetchFailureKind } from "@/lib/http/fetch-failure";
import { loggableError } from "@/lib/log-error";

/**
 * Tier 3: optional OpenAI-compatible categorizer (OpenAI, Ollama /v1, LM Studio, vLLM, OpenRouter…).
 * Only the bank description, direction and amount of each row (plus category names) are sent — never account names,
 * people or balances. Results are written with categorized_by = 'ai' and needs_review = true; a
 * person approving them confirms the merchant into Tier 2 memory. Cron-safe.
 */

const REQUEST_TIMEOUT_MS = 90_000;
export const AI_MAX_PER_RUN = 200;

export interface AiConfig {
  householdId: string;
  enabled: boolean;
  baseUrl: string;
  apiKey: string | null;
  model: string;
  temperature: number;
  maxBatchSize: number;
  autoCategorize: boolean;
  /** Collections may send a card photo to read its name and number. */
  identifyCards: boolean;
}

export const aiKeyAad = (householdId: string) => `ai-api-key:${householdId}`;

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
}

export async function loadAiConfig(householdId: string): Promise<AiConfig | null> {
  const row = await db.query.aiSettings.findFirst({ where: eq(aiSettings.householdId, householdId) });
  if (!row?.baseUrl || !row.model) return null;
  let apiKey: string | null = null;
  if (row.encryptedApiKey) {
    try {
      apiKey = decryptString(row.encryptedApiKey, aiKeyAad(householdId));
    } catch {
      apiKey = null;
    }
  }
  return {
    householdId,
    enabled: row.enabled,
    baseUrl: normalizeBaseUrl(row.baseUrl),
    apiKey,
    model: row.model,
    temperature: Number(row.temperature) || 0,
    maxBatchSize: Math.min(Math.max(row.maxBatchSize, 1), 100),
    autoCategorize: row.autoCategorize,
    identifyCards: row.identifyCards,
  };
}

function authHeaders(cfg: Pick<AiConfig, "apiKey">): Record<string, string> {
  return { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) };
}

/** A failure worked out here (an HTTP status, an unreadable answer): its message holds none of the endpoint's text. */
class AiEndpointError extends Error {}

async function readError(res: Response): Promise<string> {
  await res.body?.cancel().catch(() => undefined);
  const hint = res.status === 401 || res.status === 403 ? " (check the API key)" : res.status === 404 ? " (check the base URL and model)" : "";
  return `The AI endpoint returned HTTP ${res.status}${hint}.`;
}

const chatSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable().optional() }) })).min(1),
});

/** A message's content: text, or (for a model that reads images) text and image parts. */
export type ChatContent = string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];

export async function chat(cfg: AiConfig, messages: { role: "system" | "user"; content: ChatContent }[], json: boolean): Promise<string> {
  const body = { model: cfg.model, temperature: cfg.temperature, messages, ...(json ? { response_format: { type: "json_object" } } : {}) };
  let res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    redirect: "error",
    method: "POST",
    headers: authHeaders(cfg),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  // Some local servers reject response_format: retry once without it.
  if (res.status === 400 && json) {
    await res.body?.cancel().catch(() => undefined);
    res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      redirect: "error",
      method: "POST",
      headers: authHeaders(cfg),
      body: JSON.stringify({ ...body, response_format: undefined }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }
  if (!res.ok) throw new AiEndpointError(await readError(res));
  const parsed = chatSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new AiEndpointError("The endpoint did not return an OpenAI-style chat completion.");
  return parsed.data.choices[0].message.content ?? "";
}

/** Cheap check: list models (when supported), then a one-word completion with the chosen model. */
export async function testAiConnection(cfg: AiConfig): Promise<{ ok: boolean; message: string }> {
  try {
    let modelNote = "";
    const models = await fetch(`${cfg.baseUrl}/models`, { redirect: "error", headers: authHeaders(cfg), signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (models?.ok) {
      const j = (await models.json().catch(() => null)) as { data?: { id?: string }[] } | null;
      const ids = (j?.data ?? []).map((m) => m.id).filter(Boolean) as string[];
      if (ids.length && !ids.includes(cfg.model)) modelNote = ` (note: “${cfg.model}” is not in the endpoint's model list)`;
    } else if (models && (models.status === 401 || models.status === 403)) {
      return { ok: false, message: await readError(models) };
    }
    await chat(cfg, [{ role: "user", content: "Reply with the single word OK." }], false);
    return { ok: true, message: `Connected to the configured model.${modelNote}` };
  } catch (err) {
    // Our own failures (an HTTP status, an answer that isn't a chat reply) say so; a fetch that never
    // got an answer gives its kind. Never the endpoint's own text.
    if (err instanceof AiEndpointError) return { ok: false, message: err.message };
    return { ok: false, message: `Couldn't reach the AI endpoint: ${FETCH_FAILURE_TEXT[fetchFailureKind(err)]}.` };
  }
}

export interface AiItem {
  id: string;
  description: string;
  amountCents: number;
  /** Category ids this row may receive (family + the account owner's personal ones on personal accounts). */
  allowed: string[];
}

const resultSchema = z.object({
  results: z.array(
    z.object({
      i: z.coerce.number().int(),
      category: z.string().nullable().optional(),
      transfer: z.boolean().nullable().optional(),
    }),
  ),
});

export function extractJson(text: string): unknown {
  const fenced = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return JSON.");
  return JSON.parse(fenced.slice(start, end + 1));
}

/**
 * One request per batch; returns transaction id -> categoryId (validated against the row's allowed
 * list), plus the ids the model thinks are moves between the household's own accounts (those get no
 * category; they become transfer suggestions). Only these answers are taken from the model, so
 * rejecting a suggestion leaves nothing behind.
 */
export async function categorizeBatch(
  cfg: AiConfig,
  items: AiItem[],
  catalog: Map<string, { name: string; group: string }>,
): Promise<{ categories: Map<string, string>; transfers: Set<string> }> {
  const out = new Map<string, string>();
  const transfers = new Set<string>();
  if (!items.length) return { categories: out, transfers };
  const allowedIds = [...new Set(items.flatMap((i) => i.allowed))];
  const names = allowedIds.map((id) => catalog.get(id)).filter(Boolean) as { name: string; group: string }[];
  const system = [
    "You categorize household bank transactions.",
    "For each transaction pick exactly one category NAME from the list, or null when unsure. Prefer null over a guess.",
    `Set "transfer": true (and category null) only when the row is clearly money moving between the household's own accounts: a credit-card or loan payment, or a transfer to or from their own savings. Payments to other people are not transfers.`,
    'Reply with JSON only: {"results":[{"i":0,"category":"Groceries"},{"i":1,"category":null,"transfer":true},{"i":2,"category":null}]}',
    "Categories:",
    ...names.map((n) => `- ${n.name} (${n.group})`),
  ].join("\n");
  const user = items
    .map((it, i) => `${i}. ${it.amountCents < 0 ? "OUT" : "IN"} ${(Math.abs(it.amountCents) / 100).toFixed(2)} | ${forAi(it.description, 160)}`)
    .join("\n");
  const content = await chat(cfg, [{ role: "system", content: system }, { role: "user", content: user }], true);
  const parsed = resultSchema.safeParse(extractJson(content));
  if (!parsed.success) throw new Error("The model's JSON did not match the expected shape.");
  for (const r of parsed.data.results) {
    const item = items[r.i];
    if (!item) continue;
    if (r.transfer === true) {
      transfers.add(item.id);
      continue;
    }
    if (!r.category) continue;
    const wanted = r.category.trim().toLowerCase();
    const id = item.allowed.find((c) => catalog.get(c)?.name.toLowerCase() === wanted);
    if (id) out.set(item.id, id);
  }
  return { categories: out, transfers };
}

/**
 * Categorize uncategorized rows of the given accounts that need review (no category yet, not a
 * transfer, not excluded, not split), on accounts that count in cash flow (a brokerage's buys and dividends
 * have nothing to budget). Personal categories are offered only for rows on a personal
 * account, and only that account owner's. Returns counts; never throws for one bad batch.
 */
export async function runAiCategorization(
  cfg: AiConfig,
  accountIds: string[],
  opts: { limit?: number; createdAfter?: Date } = {},
): Promise<{ considered: number; categorized: number; transfers: number; errors: string[] }> {
  const result = { considered: 0, categorized: 0, transfers: 0, errors: [] as string[] };
  if (!accountIds.length) return result;
  const [rows, accs, cats] = await Promise.all([
    db
      .select({ id: transactions.id, accountId: transactions.accountId, description: transactions.rawDescription, amountCents: transactions.amountCents })
      .from(transactions)
      .where(
        and(
          inArray(transactions.accountId, accountIds),
          isNull(transactions.categoryId),
          eq(transactions.needsReview, true),
          eq(transactions.isTransfer, false),
          eq(transactions.isExcluded, false),
          eq(transactions.isSplit, false),
          sql`exists (select 1 from accounts a where a.id = ${transactions.accountId} and ${cashFlowAccountSql("a")})`,
          opts.createdAfter ? gt(transactions.createdAt, opts.createdAfter) : undefined,
        ),
      )
      .orderBy(sql`${transactions.date} desc`)
      .limit(Math.min(opts.limit ?? AI_MAX_PER_RUN, AI_MAX_PER_RUN)),
    db.select({ id: accounts.id, owner: accounts.createdByUserId, visibility: accounts.visibility }).from(accounts).where(inArray(accounts.id, accountIds)),
    db
      .select({ id: categories.id, name: categories.name, scope: categories.scope, owner: categories.ownerUserId, hidden: categories.isHidden, group: categoryGroups.name })
      .from(categories)
      .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
      .where(eq(categories.householdId, cfg.householdId)),
  ]);
  result.considered = rows.length;
  if (!rows.length) return result;
  const visible = cats.filter((c) => !c.hidden);
  const catalog = new Map(visible.map((c) => [c.id, { name: c.name, group: c.scope === "personal" ? "personal" : c.group }]));
  const family = visible.filter((c) => c.scope === "family").map((c) => c.id);
  const accById = new Map(accs.map((a) => [a.id, a]));
  const items: AiItem[] = rows.map((r) => {
    const a = accById.get(r.accountId);
    const personal = a?.visibility === "personal" ? visible.filter((c) => c.scope === "personal" && c.owner === a.owner).map((c) => c.id) : [];
    return { id: r.id, description: r.description, amountCents: r.amountCents, allowed: [...family, ...personal] };
  });

  for (let i = 0; i < items.length; i += cfg.maxBatchSize) {
    const batch = items.slice(i, i + cfg.maxBatchSize);
    try {
      const res = await categorizeBatch(cfg, batch, catalog);
      for (const id of res.transfers) {
        // A suggestion for the Transfers page; the row itself stays as it is.
        await recordTransferVerdict(db, cfg.householdId, id, null, "ai_transfer", null);
        result.transfers++;
      }
      for (const [id, categoryId] of res.categories) {
        const updated = await db.transaction(async (trx) => {
          await setActor(trx, "ai");
          return trx
            .update(transactions)
            .set({ categoryId, categorizedBy: "ai", needsReview: true, updatedAt: new Date() })
            // Re-check: a person may have categorized, split or marked it while the model was thinking.
            .where(and(eq(transactions.id, id), isNull(transactions.categoryId), eq(transactions.isSplit, false), eq(transactions.isTransfer, false), eq(transactions.needsReview, true)))
            .returning({ id: transactions.id });
        });
        result.categorized += updated.length;
      }
    } catch (err) {
      const msg = err instanceof Error ? (err.name === "TimeoutError" ? "Timed out waiting for the model." : err.message) : "AI request failed.";
      result.errors.push(msg.slice(0, 200));
      if (result.errors.length >= 2) break;
    }
  }
  return result;
}

declare global {
  var __dmAiAfterSync: Runs | undefined;
}

/**
 * After a sync added rows: suggest categories for the new, unmatched ones and review new transfer
 * suggestions (not awaited by the sync; never throws). One run per household at a time: rows another
 * connection brings meanwhile are looked at right after it. Only shared accounts are sent — a
 * personal account's rows go to the endpoint only when their owner runs it themselves, so an
 * admin-chosen endpoint never receives someone's private transactions unasked.
 */
export function reviewWithAiAfterSync(householdId: string, since: Date): Promise<void> {
  return runOneAtATime((globalThis.__dmAiAfterSync ??= new Map()), householdId, since, (from) =>
    reviewNewRows(householdId, from).catch((err) => console.error("[ai] review after sync failed", loggableError(err))),
  );
}

async function reviewNewRows(householdId: string, since: Date): Promise<void> {
  const cfg = await loadAiConfig(householdId);
  if (!cfg?.enabled) return;
  const transferAuto = (await loadTransferSettings(db, householdId)).aiAuto;
  if (!cfg.autoCategorize && !transferAuto) return;
  const shared = await db
    .select({ id: accounts.id, accountClass: accounts.accountClass })
    .from(accounts)
    .where(and(eq(accounts.householdId, householdId), eq(accounts.visibility, "shared"), eq(accounts.isArchived, false), isNull(accounts.mergedIntoId)));
  const ids = shared.map((a) => a.id);
  // Each step fails on its own: the categorizer's trouble doesn't cost the transfer review its turn.
  const step = (name: string, run: () => Promise<{ errors: string[] }>) =>
    run()
      .then((res) => void (res.errors.length && console.warn(`[ai] ${name}: ${res.errors[0]}`)))
      .catch((err) => console.error(`[ai] ${name} failed`, loggableError(err)));
  if (cfg.autoCategorize) await step("auto-categorize", () => runAiCategorization(cfg, ids, { createdAfter: since }));
  if (transferAuto) {
    const liability = shared.filter((a) => LIABILITY_CLASSES.has(a.accountClass)).map((a) => a.id);
    await step("transfer review", () => runAiTransferReview(cfg, ids, liability, { createdAfter: since }));
  }
}
