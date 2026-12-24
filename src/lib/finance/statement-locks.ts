import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";

/**
 * Locked statements (`reconciliations`) of accounts, for the paths that must refuse while one exists: folding a
 * duplicate feed away, inverting an account's sign. Cron-safe.
 */
export async function statementCount(tx: DbOrTx, accountIds: string[]): Promise<number> {
  if (!accountIds.length) return 0;
  const [row] = await tx.execute<{ n: string }>(sql`
    select count(*)::text as n from reconciliations
    where account_id in (${sql.join(
      accountIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
  `);
  return Number(row?.n ?? 0);
}
