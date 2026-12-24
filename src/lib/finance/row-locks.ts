import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db";
import { transactions } from "@/lib/db/schema";

/**
 * Lock these transactions for the rest of the database transaction and return them as they are now
 * (cron-safe). Rows are locked in id order, the order the split-parts trigger (migration 0033) uses too,
 * so two writers that touch overlapping rows never wait on each other in a circle. Rows of another
 * household, or gone meanwhile, are left out.
 */
export async function lockTransactionRows(tx: Tx, householdId: string, ids: readonly (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return [];
  return tx
    .select()
    .from(transactions)
    .where(and(inArray(transactions.id, unique), eq(transactions.householdId, householdId)))
    .orderBy(asc(transactions.id))
    .for("update");
}

/**
 * Lock every transaction of these accounts and the other sides of their transfers, in id order too: called once, for all of them, before
 * accounts merge, part, change places, turn their sign or go. A bulk change of some of the rows then waits, or is waited for.
 */
export async function lockAccountRows(tx: Tx, accountIds: readonly string[]) {
  if (!accountIds.length) return;
  const ids = sql.join([...new Set(accountIds)].map((id) => sql`${id}::uuid`), sql`, `);
  await tx.execute(sql`
    select count(*) from (
      select id from transactions
      where account_id in (${ids}) or id in (select transfer_pair_id from transactions where account_id in (${ids}) and transfer_pair_id is not null)
      order by id for update
    ) locked`);
}

/** The versions of the rows an update returned, by id (what an edit dialog shows next). */
export function versionsById(rows: { id: string; version: number }[]): Record<string, number> {
  return Object.fromEntries(rows.map((r) => [r.id, r.version]));
}
