"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getHousehold, recheckActiveAccounts, requireActiveAccount, requireSession, type AuthContext } from "@/lib/auth/dal";
import { sha256Hex } from "@/lib/crypto";
import { addDays, todayISO, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { importBatches, rules, transactions } from "@/lib/db/schema";
import { categorize, loadCategorizationContext } from "@/lib/finance/categorize";
import { lockAccounts } from "@/lib/finance/entry-balance";
import { lockAccountGroups } from "@/lib/finance/merge";
import { normalizeMerchant } from "@/lib/finance/merchant";
import {
  PLAN_ID_PREFIX,
  planActivityType,
  planFunds,
  planHistory,
  planRowDescription,
  planSecurityKey,
  REFERENCE_FIT_BPS,
  referenceFitBps,
  type PlanHistory,
  type ReferencePrices,
} from "@/lib/finance/plan-history";
import { PLAN_BATCH_KIND, planAccountState, writePlanDays, type PlanBatchDetails } from "@/lib/finance/plan-import";
import type { PlannedPart } from "@/lib/finance/rule-split";
import { insertPlannedSplits } from "@/lib/finance/splits";
import { checkedPlanStatement, type PlanStatement } from "@/lib/import/plan-statement";
import { fetchDailyPrices, searchFundSymbols } from "@/lib/market/quotes";
import { runAction, UserFacingError } from "./result";

const PLAN_CLASSES = new Set(["retirement", "investment"]);
const MAX_STATEMENTS = 80;
const INSERT_CHUNK = 500;

const payloadSchema = z.object({
  accountId: z.uuid(),
  statements: z.array(z.unknown()).min(1).max(MAX_STATEMENTS),
  /** Funds without a ticker: the listed fund to follow (null = printed prices only). Missing = suggest one. */
  follow: z.record(z.string().max(200), z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9.\-]{0,19}$/).nullable()).default({}),
});

/** Previews ask Yahoo for each fund's prices: 20 in 10 minutes per person. */
const PREVIEWS = { max: 20, windowMs: 10 * 60 * 1000 };
const previews = new Map<string, number[]>();
function countPreview(userId: string) {
  const now = Date.now();
  const recent = (previews.get(userId) ?? []).filter((t) => now - t < PREVIEWS.windowMs);
  if (recent.length >= PREVIEWS.max) throw new UserFacingError("That's a lot of previews. Try again in a few minutes.");
  recent.push(now);
  previews.set(userId, recent);
  if (previews.size > 1000) for (const [k, v] of previews) if (!v.some((t) => now - t < PREVIEWS.windowMs)) previews.delete(k);
}

/** Prices fetched for a preview, kept a while so the import that follows uses the same ones. */
const PRICE_TTL_MS = 30 * 60 * 1000;
const priceCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof fetchDailyPrices>> }>();
async function pricesOf(symbol: string, from: ISODate) {
  const key = `${symbol}|${from}`;
  const hit = priceCache.get(key);
  if (hit && Date.now() - hit.at < PRICE_TTL_MS) return hit.value;
  const value = await fetchDailyPrices(symbol, from);
  if (value) priceCache.set(key, { at: Date.now(), value });
  if (priceCache.size > 200) for (const [k, v] of priceCache) if (Date.now() - v.at >= PRICE_TTL_MS) priceCache.delete(k);
  return value;
}

async function planAccount(auth: AuthContext, accountId: string) {
  const { account } = await requireActiveAccount(auth, accountId, "editor", {
    archived: "That account is archived. Restore it first.",
    merged: "That account is merged into another one: import into the one it's merged into.",
  });
  if (!PLAN_CLASSES.has(account.accountClass)) throw new UserFacingError("Plan statements go into a retirement or investment account.");
  if (account.currency !== "USD") throw new UserFacingError("Plan statements are in US dollars, and this account isn't.");
  return account;
}

function readStatements(list: unknown[]): PlanStatement[] {
  try {
    return list.map(checkedPlanStatement);
  } catch {
    throw new UserFacingError("These statements couldn't be read. Pick the files again.");
  }
}

interface FollowChoice {
  symbol: string | null;
  /** Listed funds found for its name, with how closely each follows the printed prices (basis points). */
  candidates: { symbol: string; name: string; fitBps: number | null }[];
}

/** Each fund's listed prices: its own ticker's, or for a fund without one the chosen (or best found) listed fund's. */
async function references(statements: PlanStatement[], follow: Record<string, string | null>, suggest: boolean) {
  const from = addDays(statements.map((s) => s.from).sort()[0], -14);
  const { info, anchors } = planFunds(statements);
  const refs = new Map<string, ReferencePrices | null>();
  const choices: Record<string, FollowChoice> = {};
  for (const f of info.values()) {
    if (f.ticker) {
      const p = await pricesOf(f.ticker, from);
      refs.set(f.id, p ? { symbol: f.ticker, own: true, ...p } : null);
      continue;
    }
    const printed = anchors.get(f.id) ?? new Map<ISODate, number>();
    const candidates: FollowChoice["candidates"] = [];
    const found = new Map<string, ReferencePrices>();
    const tryOne = async (symbol: string, name: string) => {
      const p = await pricesOf(symbol, from);
      const ref = p ? { symbol, own: false, ...p } : null;
      if (ref) found.set(symbol, ref);
      candidates.push({ symbol, name, fitBps: ref ? referenceFitBps(printed, ref) : null });
    };
    let symbol: string | null = null;
    if (f.id in follow) {
      symbol = follow[f.id];
      if (symbol) await tryOne(symbol, symbol);
    } else if (suggest) {
      for (const c of await searchFundSymbols(f.name)) await tryOne(c.symbol, c.name);
      const best = candidates
        .filter((c) => c.fitBps !== null && c.fitBps <= REFERENCE_FIT_BPS)
        .sort((a, b) => a.fitBps! - b.fitBps!)[0];
      symbol = best?.symbol ?? null;
    }
    refs.set(f.id, symbol ? (found.get(symbol) ?? null) : null);
    choices[f.id] = { symbol: symbol && found.has(symbol) ? symbol : null, candidates };
  }
  return { refs, choices };
}

export interface PlanPreview {
  statements: { from: ISODate; to: ISODate; beginningCents: number; endingCents: number; contributionsCents: number; feesCents: number; gainCents: number; problems: string[] }[];
  plan: Omit<PlanHistory, "days" | "activity"> & {
    days: number;
    statementDays: number;
    activity: number;
    /** Each Friday's balance and every statement's own (1), for a look at the result. */
    series: [ISODate, number, 0 | 1][];
  };
  follow: Record<string, FollowChoice>;
  names: Record<string, string>;
  ownFrom: ISODate | null;
  activityFrom: ISODate | null;
  activeImport: boolean;
}

/** What importing these statements into the account would write; nothing is stored. */
export async function previewPlanImportAction(input: z.input<typeof payloadSchema>) {
  return runAction(async (): Promise<PlanPreview> => {
    const auth = await requireSession();
    const d = payloadSchema.parse(input);
    await planAccount(auth, d.accountId);
    countPreview(auth.user.id);
    const statements = readStatements(d.statements);
    const state = await planAccountState(db, d.accountId);
    const today = todayISO((await getHousehold(auth.user.householdId)).timezone);
    const { refs, choices } = await references(statements, d.follow, true);
    const plan = planHistory({ statements, references: refs, ownFrom: state.ownFrom, activityFrom: state.activityFrom, today });
    const { days, activity, ...rest } = plan;
    const series: [ISODate, number, 0 | 1][] = days
      .filter((day, i) => i === 0 || i === days.length - 1 || day.source === "statement" || new Date(`${day.date}T00:00:00Z`).getUTCDay() === 5)
      .map((day) => [day.date, day.balanceCents, day.source === "statement" ? 1 : 0]);
    const { info } = planFunds(statements);
    return {
      statements: statements
        .slice()
        .sort((a, b) => a.from.localeCompare(b.from))
        .map((s) => ({
          from: s.from,
          to: s.to,
          beginningCents: s.beginningCents,
          endingCents: s.endingCents,
          contributionsCents: s.yoursCents + s.employerCents,
          feesCents: s.feesCents,
          gainCents: s.gainCents,
          problems: s.problems,
        })),
      plan: { ...rest, days: days.length, statementDays: days.filter((x) => x.source === "statement").length, activity: activity.length, series },
      follow: choices,
      names: Object.fromEntries([...info.values()].map((f) => [f.id, f.name])),
      ownFrom: state.ownFrom,
      activityFrom: state.activityFrom,
      activeImport: state.activeImport,
    };
  });
}

/** Write the statements' history into the account, as one import that Undo reverses. */
export async function commitPlanImportAction(input: z.input<typeof payloadSchema> & { fileNames: string[] }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = payloadSchema.parse(input);
    const fileNames = z.array(z.string().trim().max(200)).max(MAX_STATEMENTS).parse(input.fileNames);
    const account = await planAccount(auth, d.accountId);
    const statements = readStatements(d.statements);
    const householdId = auth.user.householdId;
    const today = todayISO((await getHousehold(householdId)).timezone);
    // Funds without a ticker follow only what the preview showed: no new search here.
    const { refs } = await references(statements, d.follow, false);
    const { info } = planFunds(statements);

    const result = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, householdId);
      await lockAccounts(trx, [d.accountId]);
      await recheckActiveAccounts(trx, [d.accountId]);
      const state = await planAccountState(trx, d.accountId);
      if (state.activeImport) {
        throw new UserFacingError("This account already has history from plan statements. Undo that import first, then import every statement again together.");
      }
      const plan = planHistory({ statements, references: refs, ownFrom: state.ownFrom, activityFrom: state.activityFrom, today });
      if (plan.problems.length) throw new UserFacingError(plan.problems[0]);
      if (!plan.days.length && !plan.activity.length) throw new UserFacingError("Nothing to import: the account's own history already covers these statements.");

      const keyOf = new Map([...info.values()].map((f) => [f.id, planSecurityKey(f, state.holdings)]));
      const ctx = await loadCategorizationContext(trx, householdId, [
        ...new Set(plan.activity.map((a) => normalizeMerchant(planRowDescription(a)).key).filter(Boolean)),
      ]);
      await setActor(trx, "import", auth.user.id);
      const totalRows = statements.reduce((n, s) => n + s.activity.length, 0);
      const fileName = fileNames.length > 1 ? `${fileNames[0]} and ${fileNames.length - 1} more` : (fileNames[0] ?? null);
      const [batch] = await trx
        .insert(importBatches)
        .values({ householdId, userId: auth.user.id, accountId: d.accountId, kind: PLAN_BATCH_KIND, fileName, totalRows })
        .returning({ id: importBatches.id });

      const written = await writePlanDays(trx, d.accountId, plan, (f) => keyOf.get(f) ?? f, (f) => info.get(f)?.ticker ?? null);

      // The statements' rows before the account's own activity, as transactions of this import.
      const seen = new Map<string, number>();
      const planned = new Map<string, { amountCents: number; parts: PlannedPart[] }>();
      const ruleHits = new Map<string, number>();
      const values = plan.activity.map((a) => {
        const fingerprint = `${d.accountId}|${a.date}|${a.fundId}|${a.label.toLowerCase()}|${a.amountCents}|${a.units}`;
        const n = (seen.get(fingerprint) ?? 0) + 1;
        seen.set(fingerprint, n);
        const externalId = `${PLAN_ID_PREFIX}${sha256Hex(`${fingerprint}|${n}`).slice(0, 40)}`;
        const description = planRowDescription(a);
        const cat = categorize(ctx, { accountId: d.accountId, amountCents: a.amountCents, description });
        for (const id of cat.matchedRuleIds) ruleHits.set(id, (ruleHits.get(id) ?? 0) + 1);
        if (cat.split) planned.set(externalId, { amountCents: a.amountCents, parts: cat.split });
        return {
          householdId,
          accountId: d.accountId,
          externalId,
          date: a.date,
          amountCents: a.amountCents,
          currency: account.currency,
          rawDescription: description,
          payee: cat.payee,
          merchantKey: cat.merchantKey,
          categoryId: cat.categoryId,
          isSplit: !!cat.split,
          categorizedBy: cat.categorizedBy,
          needsReview: cat.needsReview,
          providerCategory: `investment:${planActivityType(a.kind)}`,
          tags: cat.tags,
          isTransfer: cat.isTransfer,
          isExcluded: cat.isExcluded,
          status: "posted" as const,
          importBatchId: batch.id,
          rawPayload: { source: "plan_statement", fund: a.fund, ticker: a.ticker, label: a.label, units: a.units, price: a.price },
        };
      });
      let imported = 0;
      const ruleSplits: { transactionId: string; amountCents: number; parts: PlannedPart[] }[] = [];
      for (let i = 0; i < values.length; i += INSERT_CHUNK) {
        const inserted = await trx
          .insert(transactions)
          .values(values.slice(i, i + INSERT_CHUNK))
          .onConflictDoNothing({ target: [transactions.accountId, transactions.externalId] })
          .returning({ id: transactions.id, externalId: transactions.externalId });
        imported += inserted.length;
        for (const t of inserted) {
          const split = t.externalId ? planned.get(t.externalId) : undefined;
          if (split) ruleSplits.push({ transactionId: t.id, ...split });
        }
      }
      await insertPlannedSplits(trx, ruleSplits);
      if (!written.balances && !written.holdings && !imported) throw new UserFacingError("Nothing new to import: every day and row is already there.");

      const details: { plan: PlanBatchDetails; from: ISODate | null; to: ISODate | null } = {
        plan: {
          ...written.details,
          statements: statements.length,
          funds: plan.funds.map((f) => ({ name: f.name, ticker: f.ticker, reference: f.reference })),
          exchanges: plan.exchanges.map((e) => ({ date: e.date, how: e.how })),
        },
        from: plan.from,
        to: plan.to,
      };
      await trx
        .update(importBatches)
        .set({ importedRows: imported, skippedRows: totalRows - imported, details })
        .where(eq(importBatches.id, batch.id));
      for (const [id, hits] of ruleHits) {
        await trx.update(rules).set({ matchCount: sql`${rules.matchCount} + ${hits}`, lastMatchedAt: new Date() }).where(eq(rules.id, id));
      }
      return { batchId: batch.id, days: written.balances, holdings: written.holdings, imported, from: plan.from, to: plan.to };
    });
    for (const path of ["/investments", "/accounts", "/transactions", "/overview", "/import", "/settings/data"]) revalidatePath(path);
    return result;
  });
}
