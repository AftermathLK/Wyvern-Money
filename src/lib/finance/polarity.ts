import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { importBatches } from "@/lib/db/schema";
import type { BalanceDetails } from "./statement-balance";
import { dissolvePairsOf } from "./transfers";

/**
 * Negate one account's balance and every recorded day of it, transactions left alone, with the balances its imports keep in
 * `import_batches.details` (a statement's opening and closing, what a balance file wrote and replaced), so a statement still
 * locks and Undo still recognizes and restores its days. A day's `updated_at` stays: it says when its balance was recorded, which
 * tells an entry before it from one after it. When it happened is kept (`metadata.turned`, microseconds): what came before moved
 * the balances the other way (`balance-replay.ts`). Must run inside a DB transaction.
 */
export async function flipBalances(tx: DbOrTx, accountId: string) {
  await turnBalances(tx, accountId);
  await tx.execute(sql`
    update accounts set metadata = jsonb_set(metadata, '{turned}', coalesce(metadata->'turned', '[]') || to_jsonb((extract(epoch from now()) * 1000000)::bigint))
    where id = ${accountId}::uuid
  `);
}

async function turnBalances(tx: DbOrTx, accountId: string) {
  await tx.execute(sql`
    update accounts set current_balance_cents = -current_balance_cents, updated_at = now() where id = ${accountId}::uuid
  `);
  await tx.execute(sql`
    update account_balance_snapshots set balance_cents = -balance_cents
    where account_id = ${accountId}::uuid
  `);
  const batches = await tx
    .select({ id: importBatches.id, accountId: importBatches.accountId, details: importBatches.details })
    .from(importBatches)
    .where(
      and(
        isNull(importBatches.undoneAt),
        sql`(${importBatches.accountId} = ${accountId}::uuid or ${importBatches.details}->'statement'->>'accountId' = ${accountId})`,
      ),
    );
  for (const b of batches) {
    const details = turnedImportBalances(b.details, accountId, b.accountId === accountId);
    if (details !== b.details) await tx.update(importBatches).set({ details }).where(eq(importBatches.id, b.id));
  }
}

type Point = { cents: number };
const turn = <T extends Point>(p: T): T => ({ ...p, cents: 0 - p.cents });

/** An import's details with this account's balances negated; the same object when it keeps none. Exported for tests. */
export function turnedImportBalances(details: Record<string, unknown>, accountId: string, ownBatch: boolean): Record<string, unknown> {
  const { statement: s, writtenValues: written, replaced, drift } = details as BalanceDetails;
  const out = { ...details };
  if (s?.accountId === accountId) {
    out.statement = {
      ...s,
      ...(s.opening ? { opening: turn(s.opening) } : {}),
      ...(s.closing ? { closing: turn(s.closing) } : {}),
      ...(s.emailed ? { emailed: s.emailed.map(turn) } : {}),
      ...(s.copies ? { copies: s.copies.map(turn) } : {}),
      ...(s.moved ? { moved: Object.fromEntries(Object.entries(s.moved).map(([d, [was, became]]) => [d, [0 - was, 0 - became]])) } : {}),
    };
  } else if (!ownBatch || (!written && !replaced)) return details;
  if (drift) out.drift = drift.map((d) => ({ ...d, ...(d.current ? { current: [0 - d.current[0], d.current[1]] } : {}), days: Object.fromEntries(Object.entries(d.days).map(([day, [c, from]]) => [day, [0 - c, from]])) }));
  if (ownBatch && written) out.writtenValues = Object.fromEntries(Object.entries(written).map(([d, c]) => [d, 0 - c]));
  if (ownBatch && replaced) out.replaced = Object.fromEntries(Object.entries(replaced).map(([d, [c, source, at, typed]]) => [d, [0 - c, source, ...(at == null ? [] : [at]), ...(typed === undefined ? [] : [0 - typed])]]));
  return out;
}

/**
 * Flip the stored polarity of one account (used when the owner toggles `invert_sign`), so the
 * history immediately matches what the sync engine will write from now on:
 * balance, balance snapshots, transaction amounts and split children are negated.
 * Auto-detected transfer pairs touching the account are dissolved (the sign relationship changed);
 * the caller re-runs transfer detection afterwards. User-set transfer flags are preserved.
 * Must run inside a DB transaction.
 */
export async function flipAccountPolarity(tx: DbOrTx, accountId: string, invertSign: boolean) {
  await tx.execute(sql`update accounts set invert_sign = ${invertSign} where id = ${accountId}::uuid`);
  await turnBalances(tx, accountId);
  await tx.execute(sql`
    update transaction_splits s set amount_cents = -s.amount_cents
    from transactions t
    where s.transaction_id = t.id and t.account_id = ${accountId}::uuid
  `);
  await tx.execute(sql`
    update transactions set amount_cents = -amount_cents, updated_at = now()
    where account_id = ${accountId}::uuid
  `);
  await dissolvePairsOf(tx, sql`select id from transactions where account_id = ${accountId}::uuid`);
}
