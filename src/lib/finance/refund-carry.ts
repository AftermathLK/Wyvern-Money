// Cron-safe: the sync engine and merging call this inside their transactions.
import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db";

/**
 * An expected refund follows its charge (and its settling deposit) when another row takes that one's place: a pending charge
 * whose posted row was here already, or a duplicate feed's row folded into the kept one. Both rows still exist until the caller
 * deletes `from`.
 */
export async function moveRefunds(tx: Tx, from: string, to: string) {
  await tx.execute(sql`
    update expected_refunds set transaction_id = ${to}::uuid, updated_at = now()
    where transaction_id = ${from}::uuid
      and not exists (select 1 from expected_refunds x where x.transaction_id = ${to}::uuid)
  `);
  await tx.execute(sql`
    update expected_refunds set received_transaction_id = ${to}::uuid, updated_at = now()
    where received_transaction_id = ${from}::uuid
      and not exists (select 1 from expected_refunds x where x.received_transaction_id = ${to}::uuid)
  `);
}
