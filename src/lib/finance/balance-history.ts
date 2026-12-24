import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { addDays, diffDays } from "@/lib/dates";
import { accountBalanceSnapshots, type AccountClass } from "@/lib/db/schema";

/**
 * Daily balances worked out from transactions (cron-safe). Real balances (sync, cron, manual,
 * statement and CSV balance imports) are anchors; every day before the latest anchor that has
 * none gets `next anchor − transactions in between`, stored as `source = 'derived'`. Walking back
 * from the NEXT anchor keeps an error local: a statement balance resets it.
 *
 * Only cash and card accounts, whose balance moves through their own transactions. Investment
 * accounts move with the market and loans with interest, so they keep only real balances.
 * Derived rows never overwrite a real one and are thrown away and rebuilt whenever the account's
 * transactions or anchors change (imports, undo, sync, merges, a change of account type).
 */

export const DERIVABLE_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>(["checking", "savings", "cash", "credit_card"]);
export const DERIVED_SOURCE = "derived";
/** Opening and closing balances of an imported statement that added up. */
export const STATEMENT_SOURCE = "statement";
/** About ten years: older transactions don't make the history longer. */
export const MAX_DERIVED_DAYS = 3660;
const INSERT_CHUNK = 1000;

export interface DayAmount {
  date: string;
  cents: number;
}

/**
 * Pure core: the derived balances for an account, newest first. `anchors` are real balances
 * (any order), `daily` the sum of each day's posted transactions.
 */
export function deriveDailyBalances(anchors: DayAmount[], daily: DayAmount[], maxDays = MAX_DERIVED_DAYS): DayAmount[] {
  if (!anchors.length || !daily.length) return [];
  const anchorAt = new Map(anchors.map((a) => [a.date, a.cents]));
  const sumAt = new Map(daily.map((d) => [d.date, d.cents]));
  const last = anchors.reduce((m, a) => (a.date > m ? a.date : m), anchors[0].date);
  const firstTx = daily.reduce((m, d) => (d.date < m ? d.date : m), daily[0].date);
  let start = addDays(firstTx, -1);
  if (diffDays(last, start) > maxDays) start = addDays(last, -maxDays);

  const out: DayAmount[] = [];
  let balance = anchorAt.get(last)!;
  // Balance at the end of day d = balance at the end of d+1 − what moved on d+1.
  for (let d = addDays(last, -1); d >= start; d = addDays(d, -1)) {
    balance -= sumAt.get(addDays(d, 1)) ?? 0;
    const anchor = anchorAt.get(d);
    if (anchor !== undefined) {
      balance = anchor;
      continue;
    }
    out.push({ date: d, cents: balance });
  }
  return out;
}

const toCents = (v: unknown) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`Balance out of range: ${String(v)}`);
  return n;
};

/** Rebuild the derived balances of these accounts. Returns how many days were written. */
export async function rebuildDerivedBalances(db: DbOrTx, accountIds: string[]): Promise<number> {
  const ids = [...new Set(accountIds)];
  if (!ids.length) return 0;
  let written = 0;
  for (const id of ids.sort()) {
    written += await db.transaction(async (tx) => {
      const [acct] = await tx.execute<{ id: string; cls: AccountClass; merged: boolean }>(sql`
        select id, account_class as cls, merged_into_id is not null as merged
        from accounts where id = ${id}::uuid for update
      `);
      if (!acct) return 0;
      await tx.execute(sql`delete from account_balance_snapshots where account_id = ${acct.id}::uuid and source = ${DERIVED_SOURCE}`);
      // A merged source's transactions live in the account it was merged into.
      if (acct.merged || !DERIVABLE_CLASSES.has(acct.cls)) return 0;
      const [anchors, daily] = await Promise.all([
        tx.execute<{ d: string; c: string }>(sql`
          select snapshot_date::text as d, balance_cents::text as c from account_balance_snapshots
          where account_id = ${acct.id}::uuid and source <> ${DERIVED_SOURCE}
        `),
        tx.execute<{ d: string; c: string }>(sql`
          select date::text as d, sum(amount_cents)::text as c from transactions
          where account_id = ${acct.id}::uuid and status <> 'pending'
          group by date
        `),
      ]);
      const derived = deriveDailyBalances(
        anchors.map((a) => ({ date: a.d, cents: toCents(a.c) })),
        daily.map((r) => ({ date: r.d, cents: toCents(r.c) })),
      );
      for (let i = 0; i < derived.length; i += INSERT_CHUNK) {
        await tx
          .insert(accountBalanceSnapshots)
          .values(derived.slice(i, i + INSERT_CHUNK).map((r) => ({ accountId: acct.id, snapshotDate: r.date, balanceCents: r.cents, source: DERIVED_SOURCE })))
          .onConflictDoNothing();
      }
      return derived.length;
    });
  }
  return written;
}

/** Every account of a household (the nightly safety net). */
export async function rebuildHouseholdDerivedBalances(db: DbOrTx, householdId: string): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`select id from accounts where household_id = ${householdId}::uuid`);
  return rebuildDerivedBalances(
    db,
    rows.map((r) => r.id),
  );
}

/** The accounts a sync of this connection can change: its own and the ones they're merged into. */
export async function connectionBalanceAccounts(db: DbOrTx, connectionId: string): Promise<string[]> {
  const rows = await db.execute<{ id: string; into: string | null }>(sql`
    select id, merged_into_id as into from accounts where connection_id = ${connectionId}::uuid
  `);
  return [...new Set(rows.flatMap((r) => (r.into ? [r.id, r.into] : [r.id])))];
}

/** Drop derived rows on these days so real balances can take their place (balance imports). */
export async function clearDerivedOn(db: DbOrTx, accountId: string, dates: string[]) {
  for (let i = 0; i < dates.length; i += INSERT_CHUNK) {
    await db.execute(sql`
      delete from account_balance_snapshots
      where account_id = ${accountId}::uuid and source = ${DERIVED_SOURCE}
        and snapshot_date in (${sql.join(dates.slice(i, i + INSERT_CHUNK).map((d) => sql`${d}::date`), sql`, `)})
    `);
  }
}
