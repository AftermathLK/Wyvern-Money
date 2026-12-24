"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AuthorizationError,
  requireSession,
  requireTransactionAccess,
  requireTransactionsAccess,
  type AuthContext,
} from "@/lib/auth/dal";
import { db, type Tx } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { categories, transactions, users } from "@/lib/db/schema";
import { getTransactionsPageData } from "@/lib/data/transactions";
import { categorizedByEnum } from "@/lib/db/schema/enums";
import type { SplitShares } from "@/lib/db/schema/types";
import { approveIntoMemory, learnFromUserEdit, memoryOwnerFor } from "@/lib/finance/categorize";
import { normalizeMerchant } from "@/lib/finance/merchant";
import { lockAccountGroups } from "@/lib/finance/merge";
import { BULK_LIMIT } from "@/lib/finance/bulk";
import { CHANGED_MEANWHILE, NOTES_CHANGED, sameVersion, shownVersionSchema } from "@/lib/finance/row-version";
import { currentMonth } from "@/lib/dates";
import { lockTransactionRows, versionsById } from "@/lib/finance/row-locks";
import { replaceSplits } from "@/lib/finance/splits";
import { dissolvePair } from "@/lib/finance/transfers";
import { sharesAreValid } from "@/lib/money";
import { runAction, UserFacingError } from "./result";

const idSchema = z.uuid();
const idsSchema = z.array(z.uuid()).min(1).max(BULK_LIMIT);

/** A category the caller may assign: family, or the caller's own personal category. */
async function assertAssignableCategory(auth: AuthContext, categoryId: string | null) {
  if (!categoryId) return null;
  const cat = await db.query.categories.findFirst({
    where: and(eq(categories.id, categoryId), eq(categories.householdId, auth.user.householdId)),
  });
  // Another member's personal one is never confirmed to exist.
  if (!cat || (cat.scope === "personal" && cat.ownerUserId !== auth.user.id)) throw new AuthorizationError("Unknown category.");
  return cat;
}

/** Load many transactions and require `editor` on every one of them (with each account's visibility). */
const requireEditableTransactions = (auth: AuthContext, ids: string[]) => requireTransactionsAccess(auth, ids, "editor");

function touch(auth: AuthContext) {
  return { userModifiedAt: new Date(), userModifiedBy: auth.user.id, updatedAt: new Date() };
}

/**
 * Locks the rows of a bulk change that are still there; refused when none is (a sync, an import or another person took them),
 * never reported as saved.
 */
async function lockRowsLeft(trx: Tx, householdId: string, rows: readonly { id: string }[]) {
  const left = await lockTransactionRows(trx, householdId, rows.map((r) => r.id));
  if (rows.length && !left.length) throw new UserFacingError("This is no longer here: a sync, an import or another person removed it. Reload the page and look again.");
}

function done() {
  revalidatePath("/transactions");
  revalidatePath("/transactions/review");
  revalidatePath("/accounts");
  revalidatePath("/overview");
  revalidatePath("/budget");
}

const updateSchema = z.object({
  id: idSchema,
  payee: z.string().trim().min(1, "Payee can't be empty").max(120).optional(),
  categoryId: z.uuid().nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  /** The notes and tags the dialog showed: a change to one of them is refused when somebody else changed that one since. */
  shown: z.object({ notes: z.string().nullable(), tags: z.array(z.string()) }).optional(),
});

/** Whether a field may be written: it is still as the person saw it, or already what they want (a try sent again). */
const stillShown = (now: unknown, shown: unknown, next: unknown) => [shown, next].some((v) => JSON.stringify(v) === JSON.stringify(now));

/** Inline edit of payee / category / notes / tags. Category edits teach merchant memory. */
export async function updateTransactionAction(input: z.input<typeof updateSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = updateSchema.parse(input);
    const { transaction: tx, account } = await requireTransactionAccess(auth, d.id, "editor");
    const patch: Partial<typeof transactions.$inferInsert> = { ...touch(auth) };

    if (d.payee !== undefined && d.payee !== tx.payee) patch.payee = d.payee;
    if (d.notes !== undefined) patch.notes = d.notes || null;
    if (d.tags !== undefined) patch.tags = [...new Set(d.tags.map((t) => t.toLowerCase()))];

    let learnCategory: { id: string; personal: boolean } | null = null;
    if (d.categoryId !== undefined) {
      if (tx.isSplit) throw new UserFacingError("This transaction is split — edit its split parts instead.");
      const cat = await assertAssignableCategory(auth, d.categoryId);
      patch.categoryId = cat?.id ?? null;
      patch.categorizedBy = cat ? "user" : "none";
      patch.needsReview = false;
      if (cat) learnCategory = { id: cat.id, personal: cat.scope === "personal" };
    }

    const version = await db.transaction(async (trx) => {
      const [current] = await lockTransactionRows(trx, auth.user.householdId, [tx.id]);
      if (!current) throw new AuthorizationError("Unknown transaction.");
      // Split meanwhile (another person, a rule): its category stays empty.
      if (d.categoryId !== undefined && current.isSplit) throw new UserFacingError("This transaction is split — edit its split parts instead.");
      const other =
        d.shown &&
        ((patch.notes !== undefined && !stillShown(current.notes, d.shown.notes, patch.notes)) || (patch.tags && !stillShown(current.tags, d.shown.tags, patch.tags)));
      if (other) throw new UserFacingError(NOTES_CHANGED);
      await setActor(trx, "person", auth.user.id);
      const [row] = await trx.update(transactions).set(patch).where(eq(transactions.id, tx.id)).returning({ version: transactions.version });
      const merchantKey = tx.merchantKey ?? normalizeMerchant(tx.rawDescription).key;
      if (learnCategory) {
        await learnFromUserEdit(trx, {
          householdId: auth.user.householdId,
          merchantKey,
          categoryId: learnCategory.id,
          cleanPayee: patch.payee ?? tx.payee,
          ownerUserId: memoryOwnerFor(auth.user.id, learnCategory.personal ? "personal" : "family", account.visibility),
        });
      } else if (patch.payee && tx.categoryId) {
        // Payee rename on an already-categorized row: remember the clean name for this merchant.
        const cat = await trx.query.categories.findFirst({ where: eq(categories.id, tx.categoryId) });
        if (cat && (cat.scope === "family" || cat.ownerUserId === auth.user.id)) {
          await learnFromUserEdit(trx, {
            householdId: auth.user.householdId,
            merchantKey,
            categoryId: cat.id,
            cleanPayee: patch.payee,
            ownerUserId: memoryOwnerFor(auth.user.id, cat.scope, account.visibility),
          });
        }
      }
      return row.version;
    });
    done();
    return { version };
  });
}

/** Manual transfer toggle. Sticky: auto-detection never touches a user-set flag again. */
export async function setTransferAction(input: { id: string; isTransfer: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ id: idSchema, isTransfer: z.boolean() }).parse(input);
    const { transaction: tx } = await requireTransactionAccess(auth, d.id, "editor");
    const version = await db.transaction(async (trx) => {
      // Both sides locked in id order; a pair that changed since the page showed it is refused.
      const locked = await lockTransactionRows(trx, auth.user.householdId, [tx.id, tx.transferPairId]);
      const current = locked.find((r) => r.id === tx.id);
      if (!current) throw new AuthorizationError("Unknown transaction.");
      if (current.transferPairId !== tx.transferPairId) throw new UserFacingError(CHANGED_MEANWHILE);
      if (d.isTransfer && current.isSplit) throw new UserFacingError("This transaction is split. Remove the split before marking it as a transfer.");
      await setActor(trx, "person", auth.user.id);
      if (!d.isTransfer && current.transferPairId) {
        await dissolvePair(trx, tx.id);
      }
      const [row] = await trx
        .update(transactions)
        .set({ isTransfer: d.isTransfer, transferUserSet: true, needsReview: false, ...touch(auth) })
        .where(eq(transactions.id, tx.id))
        .returning({ version: transactions.version });
      return row.version;
    });
    done();
    return { version };
  });
}

export async function setExcludedAction(input: { ids: string[]; isExcluded: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ ids: idsSchema, isExcluded: z.boolean() }).parse(input);
    const rows = await requireEditableTransactions(auth, d.ids);
    const versions = await db.transaction(async (trx) => {
      await lockRowsLeft(trx, auth.user.householdId, rows);
      await setActor(trx, "person", auth.user.id);
      const updated = await trx
        .update(transactions)
        .set({ isExcluded: d.isExcluded, ...touch(auth) })
        .where(inArray(transactions.id, rows.map((r) => r.id)))
        .returning({ id: transactions.id, version: transactions.version });
      return versionsById(updated);
    });
    done();
    return { updated: Object.keys(versions).length, versions };
  });
}

export async function markReviewedAction(input: { ids: string[] }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ ids: idsSchema }).parse(input);
    const rows = await requireEditableTransactions(auth, d.ids);
    // Accepting a suggestion (AI, or memory that wasn't confirmed yet) confirms it into memory.
    const suggested = rows.filter((r) => r.needsReview && r.categoryId && !r.isSplit && (r.categorizedBy === "ai" || r.categorizedBy === "memory"));
    const cats = suggested.length
      ? await db.query.categories.findMany({ where: inArray(categories.id, [...new Set(suggested.map((r) => r.categoryId!))]) })
      : [];
    const catById = new Map(cats.map((c) => [c.id, c]));
    const versions = await db.transaction(async (trx) => {
      await lockRowsLeft(trx, auth.user.householdId, rows);
      await setActor(trx, "person", auth.user.id);
      const updated = await trx
        .update(transactions)
        .set({ needsReview: false, ...touch(auth) })
        .where(inArray(transactions.id, rows.map((r) => r.id)))
        .returning({ id: transactions.id, version: transactions.version });
      const seen = new Set<string>();
      for (const r of suggested) {
        const cat = catById.get(r.categoryId!);
        const key = r.merchantKey ?? normalizeMerchant(r.rawDescription).key;
        if (!cat || !key) continue;
        if (cat.scope === "personal" && cat.ownerUserId !== auth.user.id) continue;
        const owner = memoryOwnerFor(auth.user.id, cat.scope, r.accountVisibility);
        if (seen.has(`${key}|${owner}`)) continue;
        seen.add(`${key}|${owner}`);
        await approveIntoMemory(trx, {
          householdId: auth.user.householdId,
          merchantKey: key,
          categoryId: cat.id,
          cleanPayee: r.payee,
          ownerUserId: owner,
          source: r.categorizedBy === "ai" ? "ai" : "user",
        });
      }
      return versionsById(updated);
    });
    done();
    return { updated: Object.keys(versions).length, versions };
  });
}

const reviewStateSchema = z.object({
  categoryId: z.uuid().nullable(),
  categorizedBy: z.enum(categorizedByEnum.enumValues),
  needsReview: z.boolean(),
  isExcluded: z.boolean(),
  isTransfer: z.boolean(),
  transferUserSet: z.boolean(),
});
export type ReviewState = z.infer<typeof reviewStateSchema>;

/**
 * Quick review's undo: puts back what one step changed (category, review flag, transfer and
 * excluded flags). The category must still be one the caller may assign; a linked transfer pair is
 * never made or broken here. What merchant memory learned from the step stays.
 */
export async function restoreReviewStateAction(input: { id: string; state: ReviewState }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ id: idSchema, state: reviewStateSchema }).parse(input);
    await requireTransactionAccess(auth, d.id, "editor");
    const s = d.state;
    const version = await db.transaction(async (trx) => {
      // Decided on the row as it is now (locked): a split or a transfer link made meanwhile refuses the undo.
      const [current] = await lockTransactionRows(trx, auth.user.householdId, [d.id]);
      if (!current) throw new AuthorizationError("Unknown transaction.");
      const patch: Partial<typeof transactions.$inferInsert> = {
        needsReview: s.needsReview,
        isExcluded: s.isExcluded,
        ...touch(auth),
      };
      if (s.categoryId !== current.categoryId || s.categorizedBy !== current.categorizedBy) {
        if (current.isSplit) throw new UserFacingError("This transaction is split now, so its category can't be put back.");
        if (s.categoryId && s.categoryId !== current.categoryId) {
          const cat = await trx.query.categories.findFirst({
            where: and(eq(categories.id, s.categoryId), eq(categories.householdId, auth.user.householdId)),
          });
          if (!cat || (cat.scope === "personal" && cat.ownerUserId !== auth.user.id)) {
            throw new UserFacingError("Its earlier category can't be set from your account, so this can't be undone here.");
          }
        }
        patch.categoryId = s.categoryId;
        patch.categorizedBy = s.categorizedBy;
      }
      if (s.isTransfer !== current.isTransfer || s.transferUserSet !== current.transferUserSet) {
        if (current.transferPairId) throw new UserFacingError("This transaction is linked to the other side of a transfer now. Unlink it first.");
        if (s.isTransfer && current.isSplit) throw new UserFacingError("This transaction is split now, so it can't be marked as a transfer again.");
        patch.isTransfer = s.isTransfer;
        patch.transferUserSet = s.transferUserSet;
      }
      await setActor(trx, "person", auth.user.id);
      const [row] = await trx.update(transactions).set(patch).where(eq(transactions.id, current.id)).returning({ version: transactions.version });
      return row.version;
    });
    done();
    return { version };
  });
}

/** Bulk categorize. Learns merchant memory once per distinct merchant. */
export async function bulkCategorizeAction(input: { ids: string[]; categoryId: string | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ ids: idsSchema, categoryId: z.uuid().nullable() }).parse(input);
    const cat = await assertAssignableCategory(auth, d.categoryId);
    const allowed = (await requireEditableTransactions(auth, d.ids)).filter((r) => !r.isSplit);
    if (!allowed.length) throw new UserFacingError("Nothing to categorize (split transactions are skipped).");
    const versions = await db.transaction(async (trx) => {
      // Split meanwhile: skipped like the rest, decided on the locked rows.
      const unsplit = new Set((await lockTransactionRows(trx, auth.user.householdId, allowed.map((r) => r.id))).filter((r) => !r.isSplit).map((r) => r.id));
      const rows = allowed.filter((r) => unsplit.has(r.id));
      if (!rows.length) throw new UserFacingError("Nothing to categorize (split transactions are skipped).");
      await setActor(trx, "person", auth.user.id);
      const updated = await trx
        .update(transactions)
        .set({ categoryId: cat?.id ?? null, categorizedBy: cat ? "user" : "none", needsReview: false, ...touch(auth) })
        .where(inArray(transactions.id, rows.map((r) => r.id)))
        .returning({ id: transactions.id, version: transactions.version });
      if (cat) {
        const seen = new Set<string>();
        for (const r of rows) {
          const key = r.merchantKey ?? normalizeMerchant(r.rawDescription).key;
          const owner = memoryOwnerFor(auth.user.id, cat.scope, r.accountVisibility);
          if (!key || seen.has(`${key}|${owner}`)) continue;
          seen.add(`${key}|${owner}`);
          await learnFromUserEdit(trx, {
            householdId: auth.user.householdId,
            merchantKey: key,
            categoryId: cat.id,
            cleanPayee: r.payee,
            ownerUserId: owner,
          });
        }
      }
      return versionsById(updated);
    });
    done();
    return { updated: Object.keys(versions).length, versions };
  });
}

const splitPartSchema = z.object({
  categoryId: z.uuid().nullable(),
  amountCents: z.number().int().refine(Number.isSafeInteger),
  memo: z.string().trim().max(200).nullable().optional(),
});

/** Replace a transaction's split parts (empty list = un-split). Parts must sum exactly. */
export async function saveSplitsAction(input: { id: string; parts: z.input<typeof splitPartSchema>[]; version?: number | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ id: idSchema, parts: z.array(splitPartSchema).max(50), version: shownVersionSchema }).parse(input);
    const { transaction: tx } = await requireTransactionAccess(auth, d.id, "editor");
    for (const p of d.parts) await assertAssignableCategory(auth, p.categoryId);
    const version = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      const [current] = await trx.select().from(transactions)
        .where(and(eq(transactions.id, tx.id), eq(transactions.householdId, auth.user.householdId)))
        .for("update");
      // Parts are worked out against the amount the person saw: any change since then (a new amount
      // from the bank, someone else's split) refuses the save.
      if (!current || !sameVersion(current.version, tx.version, d.version)) throw new UserFacingError(CHANGED_MEANWHILE);
      if (d.parts.length && current.transferPairId) throw new UserFacingError("Unlink the transfer before splitting it.");
      if (d.parts.length && current.isTransfer) throw new UserFacingError("Mark it as not a transfer before splitting it.");
      await setActor(trx, "person", auth.user.id);
      await replaceSplits(
        trx,
        tx.id,
        current.amountCents,
        d.parts.map((p) => ({ categoryId: p.categoryId, amountCents: p.amountCents, memo: p.memo ?? null })),
      );
      const [row] = await trx.update(transactions).set(touch(auth)).where(eq(transactions.id, tx.id)).returning({ version: transactions.version });
      return row.version;
    });
    done();
    return { version };
  });
}

/**
 * Household split-ratio tagger: who carries how much of a shared expense (userId -> bps, sums to
 * 10000). `null` clears the override (household default applies).
 */
export async function setHouseholdSplitAction(input: { ids: string[]; shares: Record<string, number> | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z
      .object({ ids: idsSchema, shares: z.record(z.uuid(), z.number().int().min(0).max(10000)).nullable() })
      .parse(input);
    let shares: SplitShares | null = null;
    if (d.shares) {
      const cleaned = Object.fromEntries(Object.entries(d.shares).filter(([, v]) => v > 0));
      if (!sharesAreValid(cleaned)) throw new UserFacingError("Shares must add up to exactly 100%.");
      const members = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.householdId, auth.user.householdId), inArray(users.id, Object.keys(cleaned))));
      if (members.length !== Object.keys(cleaned).length) throw new AuthorizationError();
      shares = cleaned;
    }
    const rows = await requireEditableTransactions(auth, d.ids);
    const versions = await db.transaction(async (trx) => {
      await lockRowsLeft(trx, auth.user.householdId, rows);
      await setActor(trx, "person", auth.user.id);
      const updated = await trx
        .update(transactions)
        .set({ householdSplit: shares, ...touch(auth) })
        .where(inArray(transactions.id, rows.map((r) => r.id)))
        .returning({ id: transactions.id, version: transactions.version });
      return versionsById(updated);
    });
    done();
    return { updated: Object.keys(versions).length, versions };
  });
}

/**
 * Rows as they are now, for quick review: a row it already settled leaves the waiting list, so after a
 * step or a dialog the page reads it again here (accounts the caller can see only; others are left out).
 */
export async function loadTransactionRowsAction(input: { ids: string[] }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ ids: z.array(z.uuid()).min(1).max(50) }).parse(input);
    const data = await getTransactionsPageData(auth, "all", { month: currentMonth(), ids: d.ids });
    return data.transactions;
  });
}
