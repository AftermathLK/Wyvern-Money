import { inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { accounts, type AccountClass, type TransferVerdict } from "@/lib/db/schema";
import { findLikelyTransfers, findPairSuggestions, loadTransferSettings, recordTransferVerdict } from "@/lib/finance/transfers";
import { chat, extractJson, type AiConfig } from "./categorizer";
import { forAi } from "./description";

/**
 * AI review of transfer suggestions (cron-safe). Two questions, both answered as suggestions only:
 *  - pairs: is this outflow and the equal inflow in another of the household's accounts the same
 *    money moving (a card payment and the payment received)?
 *  - single rows: is this a move between own accounts (card/loan payment, own savings) or not?
 * Sent per row: direction, amount, the account TYPE (checking, credit card…; never its name or
 * number), the bank description without its numbers (`forAi`) and, for pairs, how many days apart the two are. Verdicts land in
 * transfer_reviews; a person links or dismisses on the Transfers page.
 */

export const AI_TRANSFER_MAX_PER_RUN = 120;

const classLabel = (c: AccountClass | undefined) => (!c ? "account" : c === "credit_card" ? "credit card" : `${c.replace(/_/g, " ")} account`);
const money = (cents: number) => (Math.abs(cents) / 100).toFixed(2);
const clip = (s: string) => forAi(s, 140);

const pairResult = z.object({
  results: z.array(z.object({ i: z.coerce.number().int(), same: z.boolean().nullable().optional() })),
});
const singleResult = z.object({
  results: z.array(z.object({ i: z.coerce.number().int(), transfer: z.boolean().nullable().optional() })),
});

interface PairItem {
  outId: string;
  inId: string;
  amountCents: number;
  outClass: AccountClass | undefined;
  inClass: AccountClass | undefined;
  outDesc: string;
  inDesc: string;
  gap: number;
}

interface SingleItem {
  id: string;
  amountCents: number;
  accountClass: AccountClass | undefined;
  description: string;
}

async function judgePairs(cfg: AiConfig, items: PairItem[]): Promise<Map<number, boolean | null>> {
  const system = [
    "You review possible transfers between one household's own bank accounts.",
    "Each item is money leaving one of their accounts and exactly the same amount arriving in another of their accounts, a few days apart.",
    "Answer true when they are very likely the same money moving between the two accounts (for example a credit-card payment from checking and the payment received on the card, or savings to checking).",
    "Answer false when they are likely unrelated (for example a purchase and someone's refund, or a paycheck). Answer null when unsure.",
    'Reply with JSON only: {"results":[{"i":0,"same":true},{"i":1,"same":null}]}',
  ].join("\n");
  const user = items
    .map(
      (p, i) =>
        `${i}. ${money(p.amountCents)} | OUT of ${classLabel(p.outClass)}: "${clip(p.outDesc)}" | IN to ${classLabel(p.inClass)}: "${clip(p.inDesc)}" | ${p.gap} day${p.gap === 1 ? "" : "s"} apart`,
    )
    .join("\n");
  const parsed = pairResult.safeParse(extractJson(await chat(cfg, [{ role: "system", content: system }, { role: "user", content: user }], true)));
  if (!parsed.success) throw new Error("The model's JSON did not match the expected shape.");
  return new Map(parsed.data.results.filter((r) => items[r.i]).map((r) => [r.i, r.same ?? null]));
}

async function classifySingles(cfg: AiConfig, items: SingleItem[]): Promise<Map<number, boolean | null>> {
  const system = [
    "You review single bank transactions of one household.",
    "Answer true when the row is very likely money moving between the household's own accounts: a credit-card or loan payment (paid or received), or a transfer to or from their own savings or another own account.",
    "Answer false when it is spending, income, a refund, or a payment to or from another person. Answer null when unsure.",
    'Reply with JSON only: {"results":[{"i":0,"transfer":true},{"i":1,"transfer":false}]}',
  ].join("\n");
  const user = items
    .map((s, i) => `${i}. ${s.amountCents < 0 ? "OUT" : "IN"} ${money(s.amountCents)} on a ${classLabel(s.accountClass)} | ${clip(s.description)}`)
    .join("\n");
  const parsed = singleResult.safeParse(extractJson(await chat(cfg, [{ role: "system", content: system }, { role: "user", content: user }], true)));
  if (!parsed.success) throw new Error("The model's JSON did not match the expected shape.");
  return new Map(parsed.data.results.filter((r) => items[r.i]).map((r) => [r.i, r.transfer ?? null]));
}

const errText = (err: unknown) =>
  (err instanceof Error ? (err.name === "TimeoutError" ? "Timed out waiting for the model." : err.message) : "AI request failed.").slice(0, 200);

/**
 * Ask the model about suggestions it hasn't seen yet among `accountIds` (pairs need both sides in
 * the set). Callers decide the set: shared accounts for the automatic run, the caller's editable
 * ones (their own personal included) when a person presses the button.
 */
export async function runAiTransferReview(
  cfg: AiConfig,
  accountIds: string[],
  liabilityIds: string[],
  opts: { limit?: number; createdAfter?: Date; userId?: string | null } = {},
): Promise<{ pairs: number; singles: number; matched: number; flagged: number; errors: string[] }> {
  const result = { pairs: 0, singles: 0, matched: 0, flagged: 0, errors: [] as string[] };
  if (!accountIds.length) return result;
  const limit = Math.min(opts.limit ?? AI_TRANSFER_MAX_PER_RUN, AI_TRANSFER_MAX_PER_RUN);
  const settings = await loadTransferSettings(db, cfg.householdId);
  const [pairs, singles, accs] = await Promise.all([
    findPairSuggestions(db, cfg.householdId, accountIds, { suggestDays: settings.suggestDays, limit, unreviewedOnly: true, createdAfter: opts.createdAfter }),
    findLikelyTransfers(db, cfg.householdId, accountIds, liabilityIds, { limit, unreviewedOnly: true, createdAfter: opts.createdAfter, broad: true }),
    db.select({ id: accounts.id, accountClass: accounts.accountClass }).from(accounts).where(inArray(accounts.id, accountIds)),
  ]);
  const cls = new Map(accs.map((a) => [a.id, a.accountClass]));
  const inPairs = new Set(pairs.flatMap((p) => [p.out.id, p.in.id]));
  const pairItems: PairItem[] = pairs.map((p) => ({
    outId: p.out.id,
    inId: p.in.id,
    amountCents: p.in.amountCents,
    outClass: cls.get(p.out.accountId),
    inClass: cls.get(p.in.accountId),
    outDesc: p.out.description,
    inDesc: p.in.description,
    gap: p.gap,
  }));
  const singleItems: SingleItem[] = singles
    .filter((s) => !inPairs.has(s.id))
    .slice(0, Math.max(0, limit - pairItems.length))
    .map((s) => ({ id: s.id, amountCents: s.amountCents, accountClass: cls.get(s.accountId), description: s.description }));
  const size = cfg.maxBatchSize;

  for (let i = 0; i < pairItems.length && result.errors.length < 2; i += size) {
    const batch = pairItems.slice(i, i + size);
    try {
      const answers = await judgePairs(cfg, batch);
      for (const [n, same] of answers) {
        const p = batch[n];
        const verdict: TransferVerdict = same === true ? "ai_match" : same === false ? "ai_no_match" : "ai_unsure";
        await recordTransferVerdict(db, cfg.householdId, p.outId, p.inId, verdict, opts.userId ?? null);
        result.pairs++;
        if (same === true) result.matched++;
      }
    } catch (err) {
      result.errors.push(errText(err));
    }
  }
  for (let i = 0; i < singleItems.length && result.errors.length < 2; i += size) {
    const batch = singleItems.slice(i, i + size);
    try {
      const answers = await classifySingles(cfg, batch);
      for (const [n, transfer] of answers) {
        const verdict: TransferVerdict = transfer === true ? "ai_transfer" : transfer === false ? "ai_not_transfer" : "ai_unsure";
        await recordTransferVerdict(db, cfg.householdId, batch[n].id, null, verdict, opts.userId ?? null);
        result.singles++;
        if (transfer === true) result.flagged++;
      }
    } catch (err) {
      result.errors.push(errText(err));
    }
  }
  return result;
}
