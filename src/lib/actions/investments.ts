"use server";

import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AuthorizationError,
  inactiveReason,
  listAccessibleAccounts,
  requireAccountAccess,
  requireActiveAccount,
  requireSession,
  type AuthContext,
} from "@/lib/auth/dal";
import { targetRowOf } from "@/lib/data/target-mix";
import { isISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { holdings, investmentTargets } from "@/lib/db/schema";
import { BENCHMARK_SYMBOLS } from "@/lib/finance/benchmarks";
import type { Lot } from "@/lib/finance/investments";
import { addLot, changeLots, HOLDING_TEXT, lockHoldingAccount } from "@/lib/finance/lots";
import { expensePpmSchema } from "@/lib/finance/fund-fees";
import { compactWeights, targetMixSchema, targetProblem } from "@/lib/finance/target-mix";
import { normalizeTicker, quotableHolding, quoteSymbol, recomputeManualAccount, refreshQuotes } from "@/lib/market/quotes";
import { decimalToScaled, toDecimal6 } from "@/lib/money";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

const MANUAL_HOLDING_CLASSES = new Set(["investment", "retirement", "other_asset"]);
const REFRESH_COOLDOWN_MS = 60_000;
const lastRefresh = new Map<string, number>();

function done() {
  revalidatePath("/investments");
  revalidatePath("/overview");
  revalidatePath("/accounts");
}

const decimalSchema = (label: string, opts: { positive?: boolean } = {}) =>
  z
    .string()
    .trim()
    .regex(/^\d{1,12}(\.\d{1,6})?$/, `${label}: up to 12 digits and 6 decimals`)
    .refine((v) => !opts.positive || decimalToScaled(v, 6) > 0n, `${label} must be greater than 0`);

/** Refresh cached quotes for every ticker the caller can see (throttled per household). */
export async function refreshQuotesAction() {
  return runAction(async () => {
    const auth = await requireSession();
    const last = lastRefresh.get(auth.user.householdId) ?? 0;
    if (Date.now() - last < REFRESH_COOLDOWN_MS) throw new UserFacingError("Quotes were just refreshed — try again in a minute.");
    lastRefresh.set(auth.user.householdId, Date.now());
    const accts = await listAccessibleAccounts(auth, "all");
    const rows = accts.length
      ? await db
          .selectDistinct({ ticker: holdings.ticker, securityType: holdings.securityType })
          .from(holdings)
          .where(and(inArray(holdings.accountId, accts.map((a) => a.id)), quotableHolding))
      : [];
    const symbols = rows.map((r) => quoteSymbol(r.ticker, r.securityType)).filter((s): s is string => !!s);
    // A button press means "now": only quotes fetched in the last minute count as current. The market
    // comparison's funds come along (a comparison waiting for prices gets them now); the counts are the caller's own.
    const res = await refreshQuotes({ symbols: [...symbols, ...BENCHMARK_SYMBOLS], maxAgeMs: REFRESH_COOLDOWN_MS });
    const own = (t: string) => symbols.includes(t) || !BENCHMARK_SYMBOLS.includes(t);
    done();
    return { updated: res.updated.filter(own).length, failed: res.failed.filter(own), notListed: res.notListed.filter(own), fresh: symbols.length ? res.skippedFresh : 0 };
  });
}

/** A manual holding the caller may edit (manual account, editor access, not archived). */
async function requireManualHolding(auth: AuthContext, holdingId: string) {
  const h = await db.query.holdings.findFirst({ where: eq(holdings.id, holdingId) });
  if (!h) throw new AuthorizationError();
  const { account } = await requireActiveAccount(auth, h.accountId, "editor", HOLDING_TEXT);
  if (account.provider !== "manual" || !h.isManual) throw new UserFacingError("Holdings from a connected institution can't be edited here.");
  return { holding: h, account };
}

type LotChange = Parameters<typeof changeLots>[2];

/** Apply a change to a holding's lots as they are now; `change` refuses by returning the reason. */
async function applyLotChange(holding: typeof holdings.$inferSelect, change: LotChange) {
  const problem = await db.transaction((tx) => changeLots(tx, holding, change));
  if (problem) throw new UserFacingError(problem);
}

const lotSchema = z.object({
  accountId: z.uuid(),
  ticker: z.string().trim().min(1, "Ticker is required").max(20),
  name: z.string().trim().max(120).optional().nullable(),
  securityType: z.enum(["equity", "etf", "mutual_fund", "fixed_income", "crypto", "cash", "other"]),
  date: z.string().refine(isISODate, "Invalid date"),
  quantity: decimalSchema("Quantity", { positive: true }),
  costPerShare: decimalSchema("Cost per share"),
});

/** Add a tax lot (creating the manual holding on first use) and revalue the account. */
export async function addLotAction(input: z.input<typeof lotSchema>, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const d = lotSchema.parse(input);
    const ticker = normalizeTicker(d.ticker);
    if (!ticker) throw new UserFacingError("Use a ticker like VTI, BRK.B or BTC-USD.");
    const { account } = await requireActiveAccount(auth, d.accountId, "editor", HOLDING_TEXT);
    if (account.provider !== "manual") throw new UserFacingError("Add holdings to a manual account; connected accounts sync their own.");
    if (!MANUAL_HOLDING_CLASSES.has(account.accountClass)) throw new UserFacingError("Holdings belong in an investment or retirement account.");

    const lot: Lot = { id: randomUUID(), date: d.date, quantity: toDecimal6(d.quantity), costPerShare: toDecimal6(d.costPerShare) };
    const added = await db.transaction((tx) =>
      addLot(tx, { accountId: account.id, ticker, name: d.name?.trim() || null, securityType: d.securityType, lot }),
    );
    if (!added) throw new UserFacingError("That security comes from a connected institution.");

    // Best effort: price the new ticker now (cached quotes are reused for 15 minutes).
    if (added.symbol) {
      try {
        await refreshQuotes({ symbols: [added.symbol] });
      } catch {
        /* offline — the lot keeps its cost price until the next refresh */
      }
    }
    done();
    return { ticker };
  });
}

export async function deleteLotAction(input: { holdingId: string; lotId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ holdingId: z.uuid(), lotId: z.string().min(1).max(64) }).parse(input);
    const { holding } = await requireManualHolding(auth, d.holdingId);
    await applyLotChange(holding, ({ lots, metadata }) =>
      lots.some((l) => l.id === d.lotId) ? { lots: lots.filter((l) => l.id !== d.lotId), metadata } : "That lot no longer exists.",
    );
    done();
    return null;
  });
}

export async function deleteHoldingAction(input: { holdingId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ holdingId: z.uuid() }).parse(input);
    const { holding } = await requireManualHolding(auth, d.holdingId);
    await db.transaction(async (tx) => {
      await lockHoldingAccount(tx, holding.accountId);
      await tx.delete(holdings).where(eq(holdings.id, holding.id));
      await recomputeManualAccount(tx, holding.accountId);
    });
    done();
    return null;
  });
}

const priceSchema = z.object({ holdingId: z.uuid(), price: decimalSchema("Price").nullable() });

/** Set a manual unit price (for securities without a quote), or clear it to follow quotes again. */
export async function setManualPriceAction(input: z.input<typeof priceSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = priceSchema.parse(input);
    const { holding } = await requireManualHolding(auth, d.holdingId);
    await applyLotChange(holding, ({ lots, metadata }) => {
      // "No lots" deletes the holding: never let a price edit do that.
      if (!lots.length) return "Add a lot to this holding before setting its price.";
      const next = { ...metadata };
      if (d.price === null) {
        delete next.priceOverride;
        delete next.price;
      } else {
        next.priceOverride = true;
        next.price = toDecimal6(d.price);
      }
      return { lots, metadata: next };
    });
    done();
    return null;
  });
}

// -------------------------------------------------------------------------------------------------
// Target mix: the family's (any member) or the caller's own (only them). Never another member's.
// -------------------------------------------------------------------------------------------------

const targetKindSchema = z.enum(["family", "personal"]);
const saveTargetSchema = z.object({ kind: targetKindSchema, mix: targetMixSchema });

export type TargetMixInput = z.input<typeof saveTargetSchema>;

/** Set or change a target mix. */
export async function saveTargetMixAction(input: TargetMixInput) {
  return runAction(async () => {
    const auth = await requireSession();
    const { kind, mix } = saveTargetSchema.parse(input);
    const weights = compactWeights(mix.weights);
    const problem = targetProblem({ weights, bandBps: mix.bandBps });
    if (problem) throw new UserFacingError(problem);
    await db
      .insert(investmentTargets)
      .values({
        householdId: auth.user.householdId,
        scope: kind,
        ownerUserId: kind === "personal" ? auth.user.id : null,
        weights,
        bandBps: mix.bandBps,
      })
      .onConflictDoUpdate({
        target: [investmentTargets.householdId, investmentTargets.scope, investmentTargets.ownerUserId],
        set: { weights, bandBps: mix.bandBps, updatedAt: new Date() },
      });
    revalidatePath("/investments");
    return null;
  });
}

/** Remove a target mix: the holdings stay as they are. */
export async function removeTargetMixAction(input: { kind: "family" | "personal" }) {
  return runAction(async () => {
    const auth = await requireSession();
    const kind = targetKindSchema.parse(input.kind);
    await db.delete(investmentTargets).where(targetRowOf(auth, kind));
    revalidatePath("/investments");
    return null;
  });
}

const fundCostSchema = z.object({
  holdingIds: z.array(z.uuid()).min(1).max(50),
  /** Null clears it: Yahoo's cost, if any, counts again. */
  ppm: expensePpmSchema.nullable(),
});

/** Type a fund's yearly cost on its holdings (editor access on each one's account, any provider), or clear it. */
export async function saveFundCostAction(input: z.input<typeof fundCostSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = fundCostSchema.parse(input);
    const ids = [...new Set(d.holdingIds)];
    const rows = await db.select({ id: holdings.id, accountId: holdings.accountId }).from(holdings).where(inArray(holdings.id, ids));
    if (rows.length !== ids.length) throw new AuthorizationError();
    for (const accountId of new Set(rows.map((r) => r.accountId))) {
      const { account } = await requireAccountAccess(auth, accountId, "editor");
      // Holdings of an archived account or a merged-away feed aren't on the page.
      if (inactiveReason(account)) throw new AuthorizationError();
    }
    await db.update(holdings).set({ expenseRatioPpm: d.ppm, updatedAt: new Date() }).where(inArray(holdings.id, ids));
    revalidatePath("/investments");
    return { count: ids.length };
  });
}
