import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import type { ActorKind } from "@/lib/finance/change-history";

/**
 * Who or what is changing transactions in the current database transaction, for the change history (the
 * `transactions_change_log` trigger reads `dm.actor`). Lasts until the transaction ends, so call it inside
 * `db.transaction(...)`: outside one it lasts a single statement. Without it, a person's edit is still credited
 * to them when the update sets `user_modified_by`; anything else reads as "system". Cron-safe.
 */
export async function setActor(tx: DbOrTx, kind: ActorKind, userId?: string | null): Promise<void> {
  await tx.execute(sql`select set_config('dm.actor', ${userId ? `${kind}:${userId}` : kind}, true)`);
}

/** Changes made from here to the end of the transaction aren't recorded (a restore, an internal move). */
export async function quietHistory(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select set_config('dm.actor', 'quiet', true)`);
}

/**
 * Run `fn` with a transaction-local setting, then put the previous value back. Only on success: after an error the
 * transaction (or the savepoint around `fn`) rolls back, which undoes the setting anyway.
 */
async function withSetting<T>(tx: DbOrTx, name: "dm.actor" | "dm.lock", value: string, fn: () => Promise<T>): Promise<T> {
  const [prev] = await tx.execute<{ v: string | null }>(sql`select current_setting(${name}, true) as v`);
  await tx.execute(sql`select set_config(${name}, ${value}, true)`);
  const out = await fn();
  await tx.execute(sql`select set_config(${name}, ${prev?.v ?? ""}, true)`);
  return out;
}

/** Run `fn` as another actor, then put the previous one back (a step inside someone else's transaction). */
export async function asActor<T>(tx: DbOrTx, kind: ActorKind, userId: string | null, fn: () => Promise<T>): Promise<T> {
  return withSetting(tx, "dm.actor", userId ? `${kind}:${userId}` : kind, fn);
}

/** Run `fn` without recording what it changes, then put the previous actor back. */
export async function quietly<T>(tx: DbOrTx, fn: () => Promise<T>): Promise<T> {
  return withSetting(tx, "dm.actor", "quiet", fn);
}

/**
 * Move rows of locked statements along with their statements (a merged group's shown account changing), unrecorded:
 * to a person it is the same account. Amounts and dates stay; the caller moves the statements too.
 */
export async function movingLockedRows<T>(tx: DbOrTx, fn: () => Promise<T>): Promise<T> {
  return withSetting(tx, "dm.lock", "off", () => withSetting(tx, "dm.actor", "quiet", fn));
}

/**
 * Lets this transaction change or delete rows of locked statements (the `transactions_lock_guard` trigger):
 * only for deliberate removals of whole accounts or households (deleting an account, removing a connection,
 * restoring a backup), where the statements go too.
 */
export async function allowLockedChanges(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select set_config('dm.lock', 'off', true)`);
}

/** The lock guard's error (a change a code path should have refused first). */
export function isLockedError(err: unknown): boolean {
  return err instanceof Error && /dm_locked:/.test(`${err.message} ${(err as { cause?: Error }).cause?.message ?? ""}`);
}
