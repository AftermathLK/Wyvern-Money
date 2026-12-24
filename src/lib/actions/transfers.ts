"use server";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AuthorizationError,
  hasAccess,
  listAccessibleAccounts,
  requireRole,
  requireSession,
  requireTransactionAccess,
  type AuthContext,
} from "@/lib/auth/dal";
import { loadAiConfig } from "@/lib/ai/categorizer";
import { runAiTransferReview } from "@/lib/ai/transfers";
import { db } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { households, transactions, transferReviews } from "@/lib/db/schema";
import { aiTransferAccountIds, getLinkCandidates } from "@/lib/data/transfers";
import { lockTransactionRows } from "@/lib/finance/row-locks";
import { CHANGED_MEANWHILE } from "@/lib/finance/row-version";
import {
  detectTransfers,
  dissolvePair,
  findPairSuggestions,
  linkTransferPair,
  loadTransferSettings,
  recordTransferVerdict,
  TRANSFER_SUGGEST_MAX,
  TRANSFER_WINDOW_MAX,
  unpairTransfer,
} from "@/lib/finance/transfers";
import { runAction, UserFacingError } from "./result";

const idSchema = z.uuid();
const ALL_HISTORY = "1900-01-01";

declare global {
  var __dmAiCooldown: Map<string, number> | undefined;
}

function done() {
  revalidatePath("/rules/transfers");
  revalidatePath("/transactions");
  revalidatePath("/transactions/review");
  revalidatePath("/overview");
  revalidatePath("/budget");
  revalidatePath("/recurring");
}

const settingsSchema = z
  .object({
    autoMatch: z.boolean(),
    windowDays: z.number().int().min(0).max(TRANSFER_WINDOW_MAX),
    suggestDays: z.number().int().min(1).max(TRANSFER_SUGGEST_MAX),
    aiAuto: z.boolean(),
  })
  .refine((d) => d.suggestDays >= d.windowDays, { message: "Suggestions must look at least as far as automatic matching." });

/**
 * Household transfer settings (owner/admin). Turning matching on, or widening it, matches right away: in everyone's accounts,
 * since it is the household's setting, but the answer counts only the pairs of the person who changed it.
 */
export async function updateTransferSettingsAction(input: z.input<typeof settingsSchema>) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const d = settingsSchema.parse(input);
    await db
      .update(households)
      .set({ transferAutoMatch: d.autoMatch, transferWindowDays: d.windowDays, transferSuggestDays: d.suggestDays, transferAiAuto: d.aiAuto })
      .where(eq(households.id, auth.user.householdId));
    let matched = 0;
    if (d.autoMatch) {
      matched = await detectTransfers(db, auth.user.householdId, { since: ALL_HISTORY, editor: auth.user.id });
      await detectTransfers(db, auth.user.householdId, { since: ALL_HISTORY });
    }
    done();
    return { matched };
  });
}

/** One pass of matching over all history of the accounts the presser may edit, even while automatic matching is off. */
export async function matchTransfersNowAction() {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const matched = await detectTransfers(db, auth.user.householdId, { since: ALL_HISTORY, force: true, editor: auth.user.id });
    done();
    return { matched };
  });
}

/** Both rows, editable by the caller, in a shape that can be one transfer. Returns [outflow, inflow]. */
async function linkablePair(auth: AuthContext, aId: string, bId: string) {
  if (aId === bId) throw new UserFacingError("Pick two different transactions.");
  const [{ transaction: a }, { transaction: b }] = await Promise.all([
    requireTransactionAccess(auth, aId, "editor"),
    requireTransactionAccess(auth, bId, "editor"),
  ]);
  if (a.accountId === b.accountId) throw new UserFacingError("Both sides are in the same account — a transfer moves money between two accounts.");
  if (a.amountCents !== -b.amountCents || a.amountCents === 0) {
    throw new UserFacingError("A transfer has the same amount on both sides (one out, one in). If a fee was added, split it off first.");
  }
  if (a.isSplit || b.isSplit) throw new UserFacingError("Split transactions can't be linked as a transfer.");
  if (a.status === "pending" || b.status === "pending") throw new UserFacingError("Wait until both have posted, then link them.");
  if (a.transferPairId || b.transferPairId) throw new UserFacingError("One of them is already linked to another transaction — unlink that first.");
  return a.amountCents < 0 ? ([a, b] as const) : ([b, a] as const);
}

/** Link two rows as one transfer (a card payment and the matching bank charge). */
export async function linkTransfersAction(input: { a: string; b: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ a: idSchema, b: idSchema }).parse(input);
    const [out, inflow] = await linkablePair(auth, d.a, d.b);
    await db.transaction(async (trx) => {
      await setActor(trx, "person", auth.user.id);
      await linkTransferPair(trx, out.id, inflow.id, auth.user.id);
    });
    done();
    return null;
  });
}

/**
 * Undo a link: both rows stop being transfers, and this pair is remembered as "not a pair" so
 * automatic matching never puts it back. Needs edit access to both sides; with only one side,
 * "Not a transfer" on that row is the way out.
 */
export async function unlinkTransferAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = idSchema.parse(input.id);
    const { transaction: tx } = await requireTransactionAccess(auth, id, "editor");
    if (!tx.transferPairId) throw new UserFacingError("This transaction isn't linked to another one.");
    const partnerId = tx.transferPairId;
    try {
      await requireTransactionAccess(auth, partnerId, "editor");
    } catch (err) {
      if (err instanceof AuthorizationError) throw new UserFacingError("The other side is in an account you can't edit. Use “Not a transfer” on this row instead.");
      throw err;
    }
    const [outId, inId] = tx.amountCents < 0 ? [tx.id, partnerId] : [partnerId, tx.id];
    await db.transaction(async (trx) => {
      const locked = await lockTransactionRows(trx, auth.user.householdId, [tx.id, partnerId]);
      if (locked.find((r) => r.id === tx.id)?.transferPairId !== partnerId) throw new UserFacingError(CHANGED_MEANWHILE);
      await setActor(trx, "person", auth.user.id);
      await unpairTransfer(trx, tx.id);
      await trx
        .update(transactions)
        .set({ isTransfer: false, transferUserSet: false, userModifiedAt: new Date(), userModifiedBy: auth.user.id, updatedAt: new Date() })
        .where(inArray(transactions.id, [outId, inId]));
      await recordTransferVerdict(trx, auth.user.householdId, outId, inId, "dismissed", auth.user.id);
    });
    done();
    return { outId, inId };
  });
}

const reviewKeySchema = z.object({ id: idSchema, partnerId: idSchema.nullable() });

/** Canonical (outflow, inflow) of a suggestion the caller may edit. */
async function reviewKey(auth: AuthContext, id: string, partnerId: string | null): Promise<[string, string | null]> {
  const { transaction: tx } = await requireTransactionAccess(auth, id, "editor");
  if (!partnerId) return [tx.id, null];
  const { transaction: p } = await requireTransactionAccess(auth, partnerId, "editor");
  return tx.amountCents < 0 ? [tx.id, p.id] : [p.id, tx.id];
}

/** "Not a pair" / "Not a transfer" on a suggestion: it stops being suggested (and auto-matched). */
export async function dismissTransferSuggestionAction(input: z.input<typeof reviewKeySchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = reviewKeySchema.parse(input);
    const [a, b] = await reviewKey(auth, d.id, d.partnerId);
    // Automatic matching may have linked these rows since the suggestion was shown: "not a pair" (or "not a
    // transfer" for a lone row) dissolves that automatic link too. A link a person made stays.
    const [seen] = await db.select({ pair: transactions.transferPairId }).from(transactions).where(eq(transactions.id, a));
    const seenPair = seen?.pair ?? null;
    let dissolved = false;
    await db.transaction(async (trx) => {
      const locked = await lockTransactionRows(trx, auth.user.householdId, [a, b, seenPair]);
      const row = locked.find((r) => r.id === a);
      if (!row || row.transferPairId !== seenPair) throw new UserFacingError(CHANGED_MEANWHILE);
      const partner = seenPair ? locked.find((r) => r.id === seenPair) : undefined;
      if (partner && !row.transferUserSet && (b === null || partner.id === b)) {
        await setActor(trx, "person", auth.user.id);
        await dissolvePair(trx, a);
        await trx.update(transactions).set({ isTransfer: false, updatedAt: new Date() }).where(eq(transactions.id, a));
        dissolved = true;
      }
      await recordTransferVerdict(trx, auth.user.householdId, a, b, "dismissed", auth.user.id);
    });
    if (dissolved) done();
    else revalidatePath("/rules/transfers");
    return null;
  });
}

/** Undo a dismissal (the toast's Undo). */
export async function restoreTransferSuggestionAction(input: z.input<typeof reviewKeySchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = reviewKeySchema.parse(input);
    const [a, b] = await reviewKey(auth, d.id, d.partnerId);
    await db
      .delete(transferReviews)
      .where(
        and(
          eq(transferReviews.householdId, auth.user.householdId),
          eq(transferReviews.transactionId, a),
          b ? eq(transferReviews.partnerId, b) : isNull(transferReviews.partnerId),
          eq(transferReviews.verdict, "dismissed"),
        ),
      );
    revalidatePath("/rules/transfers");
    return null;
  });
}

/**
 * Mark lone rows as transfers without a partner — a card payment whose bank side isn't tracked
 * here. Sticky, like the row menu's "Mark as transfer".
 */
export async function markAsTransfersAction(input: { ids: string[] }) {
  return runAction(async () => {
    const auth = await requireSession();
    const ids = z.array(idSchema).min(1).max(500).parse(input.ids);
    const editable = (await listAccessibleAccounts(auth, "all", { includeArchived: true }))
      .filter((a) => hasAccess(a.accessLevel, "editor"))
      .map((a) => a.id);
    if (!editable.length) throw new AuthorizationError();
    const updated = await db.transaction(async (trx) => {
      await lockTransactionRows(trx, auth.user.householdId, ids);
      await setActor(trx, "person", auth.user.id);
      const rows = await trx
        .update(transactions)
        .set({ isTransfer: true, transferUserSet: true, needsReview: false, userModifiedAt: new Date(), userModifiedBy: auth.user.id, updatedAt: new Date() })
        .where(
          and(
            inArray(transactions.id, ids),
            eq(transactions.householdId, auth.user.householdId),
            inArray(transactions.accountId, editable),
            eq(transactions.isSplit, false),
          ),
        )
        .returning({ id: transactions.id });
      if (rows.length) {
        await trx.delete(transferReviews).where(and(inArray(transferReviews.transactionId, rows.map((r) => r.id)), isNull(transferReviews.partnerId)));
      }
      return rows.length;
    });
    if (!updated) throw new UserFacingError("Nothing changed — those rows are split, or in accounts you can't edit.");
    done();
    return { updated };
  });
}

/** Link every suggestion the AI judged to be the same money (on accounts the caller can edit), each row once. */
export async function linkAiMatchesAction() {
  return runAction(async () => {
    const auth = await requireSession();
    const { all } = await aiTransferAccountIds(auth);
    const settings = await loadTransferSettings(db, auth.user.householdId);
    const suggestions = await findPairSuggestions(db, auth.user.householdId, all, { suggestDays: settings.suggestDays, limit: 1000 });
    const matches = suggestions.filter((s) => s.verdict === "ai_match").sort((a, b) => a.gap - b.gap);
    // A row the AI matched with two partners is ambiguous: leave both for a person.
    const seen = new Map<string, number>();
    for (const m of matches) for (const id of [m.out.id, m.in.id]) seen.set(id, (seen.get(id) ?? 0) + 1);
    const clear = matches.filter((m) => seen.get(m.out.id) === 1 && seen.get(m.in.id) === 1);
    await db.transaction(async (trx) => {
      await lockTransactionRows(trx, auth.user.householdId, clear.flatMap((m) => [m.out.id, m.in.id]));
      await setActor(trx, "person", auth.user.id);
      for (const m of clear) await linkTransferPair(trx, m.out.id, m.in.id, auth.user.id);
    });
    done();
    return { linked: clear.length, ambiguous: matches.length - clear.length };
  });
}

/**
 * Ask the AI about suggestions it hasn't seen, on accounts the caller can edit — their own personal
 * accounts included, which the automatic run never sends.
 */
export async function reviewTransfersWithAiAction() {
  return runAction(async () => {
    const auth = await requireSession();
    const cfg = await loadAiConfig(auth.user.householdId);
    if (!cfg?.enabled) throw new UserFacingError("The AI categorizer is off. An owner or admin can turn it on under AI categorizer.");
    const key = `${auth.user.householdId}:transfers`;
    const cooldown = (globalThis.__dmAiCooldown ??= new Map());
    if (Date.now() - (cooldown.get(key) ?? 0) < 30_000) throw new UserFacingError("A run just started — give it half a minute.");
    cooldown.set(key, Date.now());
    try {
      const { all, liability } = await aiTransferAccountIds(auth);
      const res = await runAiTransferReview(cfg, all, liability, { userId: auth.user.id });
      revalidatePath("/rules/transfers");
      return res;
    } finally {
      cooldown.set(key, Date.now() - 25_000);
    }
  });
}

/** Candidates for the "Link to…" dialog. */
export async function getLinkCandidatesAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    return getLinkCandidates(auth, idSchema.parse(input.id));
  });
}

