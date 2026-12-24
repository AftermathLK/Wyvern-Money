import { asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { transactions, transactionSplits } from "@/lib/db/schema";
import type { SplitShares } from "@/lib/db/schema/types";
import { allocateCents, MoneyError, sumCents } from "@/lib/money";
import { logPartsChange } from "./history-log";
import { releasePartners } from "./transfers";

type SplitPart = typeof transactionSplits.$inferSelect;
type TxRow = typeof transactions.$inferSelect;

export interface SplitInput {
  categoryId: string | null;
  amountCents: number;
  memo?: string | null;
  householdSplit?: SplitShares | null;
}

/** Children must be same-sign as the parent, non-zero, and sum EXACTLY to the parent amount. */
export function validateSplits(parentAmountCents: number, splits: SplitInput[]): void {
  if (splits.length < 2) throw new MoneyError("A split needs at least two parts.");
  if (splits.length > 50) throw new MoneyError("Too many split parts.");
  for (const s of splits) {
    if (!Number.isSafeInteger(s.amountCents) || s.amountCents === 0) throw new MoneyError("Split amounts must be non-zero.");
    if (Math.sign(s.amountCents) !== Math.sign(parentAmountCents)) {
      throw new MoneyError("Split parts must have the same sign as the transaction.");
    }
  }
  const total = sumCents(splits.map((s) => s.amountCents));
  if (total !== parentAmountCents) {
    throw new MoneyError(`Split parts must add up to the transaction amount (off by ${Math.abs(parentAmountCents - total)}¢).`);
  }
}

/**
 * A split's part amounts for a new total, in the same order. The same total keeps them as they are;
 * another keeps their proportions (largest remainder, so they add up to the cent). A part that comes to
 * 0¢ stays in the list as 0 for the caller to drop. Null when the split can't follow: the new total is
 * zero or has the other sign, or fewer than two parts would be left.
 */
export function followAmount(parts: number[], total: number): number[] | null {
  if (parts.length < 2) return null;
  if (sumCents(parts) === total) return [...parts];
  if (total === 0 || parts.some((p) => p === 0 || Math.sign(p) !== Math.sign(total))) return null;
  const out = allocateCents(total, parts.map(Math.abs));
  return out.filter((p) => p !== 0).length >= 2 ? out : null;
}

/** The split parts of these transactions, in their order, by transaction id. */
export async function loadSplitParts(tx: DbOrTx, transactionIds: string[]): Promise<Map<string, SplitPart[]>> {
  const out = new Map<string, SplitPart[]>();
  if (!transactionIds.length) return out;
  const rows = await tx
    .select()
    .from(transactionSplits)
    .where(inArray(transactionSplits.transactionId, transactionIds))
    .orderBy(asc(transactionSplits.sortOrder));
  for (const r of rows) out.set(r.transactionId, [...(out.get(r.transactionId) ?? []), r]);
  return out;
}

/**
 * A split carried onto another row (a replaced pending charge's split onto its posted row), through `applySplitParts`, with
 * who made it (`by`: a rule may split its own again, never a person's). A split row is never a transfer, so the target is
 * read here, locked: one a person marked or linked stays and the split doesn't follow (`"kept-transfer"`); an automatic one
 * is no transfer any more, a pair dissolved on both sides. Every carry goes through this, so the sync engine's paths can't
 * differ.
 */
export async function carrySplitTo(
  tx: DbOrTx,
  targetId: string,
  amountCents: number,
  parts: SplitPart[],
  by: TxRow["categorizedBy"],
): Promise<"same" | "rescaled" | "dropped" | "kept-transfer"> {
  const [target] = await tx
    .select({ transferPairId: transactions.transferPairId, isTransfer: transactions.isTransfer, transferUserSet: transactions.transferUserSet })
    .from(transactions)
    .where(eq(transactions.id, targetId))
    .for("update");
  if (target?.isTransfer && target.transferUserSet) return "kept-transfer";
  if (target?.transferPairId) await releasePartners(tx, [targetId]);
  await tx.update(transactions).set({ transferPairId: null, isTransfer: false, categorizedBy: by, updatedAt: new Date() }).where(eq(transactions.id, targetId));
  return applySplitParts(tx, targetId, amountCents, parts);
}

/**
 * Put a split on a transaction whose amount may no longer be the split's total: a pending charge replaced
 * by its posted row, or an amount the bank changed (a tip added). The parts follow `followAmount`; when
 * they had to change, the transaction is flagged for review. When they can't follow, it is no longer split:
 * it takes the largest part's category and is flagged for review. Replaces any parts it had.
 */
export async function applySplitParts(
  tx: DbOrTx,
  transactionId: string,
  amountCents: number,
  parts: SplitPart[],
): Promise<"same" | "rescaled" | "dropped"> {
  const before = (await loadSplitParts(tx, [transactionId])).get(transactionId) ?? [];
  await tx.delete(transactionSplits).where(eq(transactionSplits.transactionId, transactionId));
  const amounts = followAmount(parts.map((p) => p.amountCents), amountCents);
  if (!amounts) {
    await logPartsChange(tx, transactionId, before, []);
    const largest = [...parts].sort((a, b) => Math.abs(b.amountCents) - Math.abs(a.amountCents))[0];
    await tx
      .update(transactions)
      .set({ isSplit: false, categoryId: largest?.categoryId ?? null, needsReview: true })
      .where(eq(transactions.id, transactionId));
    return "dropped";
  }
  const kept = parts.map((p, i) => ({ p, amountCents: amounts[i] })).filter((k) => k.amountCents !== 0);
  await tx.insert(transactionSplits).values(
    kept.map(({ p, amountCents: cents }, i) => ({
      transactionId,
      categoryId: p.categoryId,
      amountCents: cents,
      memo: p.memo,
      householdSplit: p.householdSplit,
      sortOrder: i,
    })),
  );
  await logPartsChange(tx, transactionId, before, kept.map(({ p, amountCents: cents }) => ({ categoryId: p.categoryId, amountCents: cents })));
  const same = amounts.every((a, i) => a === parts[i].amountCents);
  await tx
    .update(transactions)
    .set({ isSplit: true, categoryId: null, ...(same ? {} : { needsReview: true }) })
    .where(eq(transactions.id, transactionId));
  return same ? "same" : "rescaled";
}

/**
 * The parts a rule planned for rows just inserted with `isSplit` (`categorize` → `split`). Checked like a
 * person's split, so a part that doesn't add up throws (and the insert rolls back) instead of being stored.
 */
export async function insertPlannedSplits(tx: DbOrTx, rows: { transactionId: string; amountCents: number; parts: SplitInput[] }[]) {
  const values = rows.flatMap((r) => {
    validateSplits(r.amountCents, r.parts);
    return r.parts.map((p, i) => ({ transactionId: r.transactionId, categoryId: p.categoryId, amountCents: p.amountCents, sortOrder: i }));
  });
  for (let i = 0; i < values.length; i += 500) await tx.insert(transactionSplits).values(values.slice(i, i + 500));
}

/** Replace a transaction's splits atomically (call inside a DB transaction). Empty = unsplit. */
export async function replaceSplits(tx: DbOrTx, transactionId: string, parentAmountCents: number, splits: SplitInput[]) {
  if (splits.length) validateSplits(parentAmountCents, splits);
  const before = (await loadSplitParts(tx, [transactionId])).get(transactionId) ?? [];
  await logPartsChange(tx, transactionId, before, splits);
  await tx.delete(transactionSplits).where(eq(transactionSplits.transactionId, transactionId));
  if (splits.length === 0) {
    await tx.update(transactions).set({ isSplit: false }).where(eq(transactions.id, transactionId));
    return;
  }
  await tx.insert(transactionSplits).values(
    splits.map((s, i) => ({
      transactionId,
      categoryId: s.categoryId,
      amountCents: s.amountCents,
      memo: s.memo ?? null,
      householdSplit: s.householdSplit ?? null,
      sortOrder: i,
    })),
  );
  await tx
    .update(transactions)
    .set({ isSplit: true, categoryId: null, needsReview: false, categorizedBy: "user" })
    .where(eq(transactions.id, transactionId));
}
