import { and, eq, inArray, sql } from "drizzle-orm";
import { addDays, type ISODate } from "@/lib/dates";
import type { DbOrTx } from "@/lib/db";
import type { accounts } from "@/lib/db/schema";
import { transactionAliases, transactions } from "@/lib/db/schema";
import { matchPending, matchTransactions, MERGE_MATCH_WINDOW_DAYS, PENDING_POSTS_WITHIN_DAYS, reportOf, type FeedReport } from "@/lib/finance/feed-match";
import { asCandidate, namesSeenTogether, rowsOfOtherFeeds } from "@/lib/finance/merge";
import type { NormalizedTransaction, SyncResult } from "./types";

/**
 * Pending charges of a feed that never says what became of them (cron-safe). Plaid names the charge a posted one replaces and
 * lists what was cancelled; SimpleFIN just stops listing a pending charge, and the posted one comes under another id. So for the
 * accounts such a feed answered for in full (`SyncResult.pendingListedFor`), a stored pending charge it no longer lists is
 * told here the way Plaid tells it: replaced by the row it became, else removed.
 */

type Feed = Pick<typeof accounts.$inferSelect, "id" | "externalId" | "mergedIntoId" | "invertSign" | "currency">;

interface Pending {
  /** The feed's account, and its own id of the charge. */
  accountId: string;
  externalId: string;
  date: ISODate;
  authorizedDate: ISODate | null;
  /** In the stored sign. */
  amountCents: number;
  merchantKey: string | null;
  createdAt: Date;
  /** A person worked on it: notes, a category, a receipt, an expected refund. */
  touched: boolean;
}

/** What these feeds had pending: rows of their own (a merged feed's sit in the kept account) and charges they share with another feed. */
export async function storedPending(db: DbOrTx, feedIds: string[]): Promise<Pending[]> {
  if (!feedIds.length) return [];
  const ids = sql.join(feedIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = await db.execute<{ account_id: string; external_id: string; date: string; authorized: string | null; cents: string; merchant_key: string | null; created: string; touched: boolean }>(sql`
    select a.id as account_id,
      case when a.merged_into_id is null then t.external_id else substr(t.external_id, length('merge:' || a.id || ':') + 1) end as external_id,
      t.date::text as date, t.authorized_date::text as authorized, t.amount_cents::text as cents, t.merchant_key,
      t.created_at::text as created,
      (t.user_modified_at is not null
        or exists (select 1 from transaction_receipts r where r.transaction_id = t.id)
        or exists (select 1 from expected_refunds e where e.transaction_id = t.id)) as touched
    from accounts a
    join transactions t on t.account_id = coalesce(a.merged_into_id, a.id) and t.status = 'pending' and t.reconciliation_id is null
      and case when a.merged_into_id is null then t.external_id not like 'merge:%' else t.external_id like 'merge:' || a.id || ':%' end
    where a.id in (${ids})
    union all
    select l.account_id, l.external_id, l.reported->>'date', l.reported->>'authorizedDate', l.reported->>'amountCents', l.reported->>'merchantKey', l.created_at::text, false
    from transaction_aliases l where l.account_id in (${ids}) and l.reported->>'pending' = 'true'
  `);
  return rows.map((r) => ({
    accountId: r.account_id,
    externalId: r.external_id,
    date: r.date,
    authorizedDate: r.authorized,
    amountCents: Number(r.cents),
    merchantKey: r.merchant_key,
    createdAt: new Date(r.created),
    touched: r.touched,
  }));
}

interface Stored {
  at: Date;
  /** A pending charge became it already. */
  settled: boolean;
  /** Another feed has it as well. */
  shared: boolean;
}

/** The rows here of what this feed lists, by its own id, and when they were first stored. */
async function storedSince(db: DbOrTx, feed: Feed, externalIds: string[]): Promise<Map<string, Stored>> {
  const out = new Map<string, Stored>();
  for (let i = 0; i < externalIds.length; i += 500) {
    const ids = externalIds.slice(i, i + 500);
    const list = sql.join(ids.map((e) => sql`${e}`), sql`, `);
    const own = feed.mergedIntoId
      ? []
      : await db.execute<{ external_id: string; created: string; settled: boolean; shared: boolean }>(sql`
          select t.external_id, t.created_at::text as created, t.was_pending as settled, exists (select 1 from transaction_aliases l where l.transaction_id = t.id) as shared
          from transactions t where t.account_id = ${feed.id}::uuid and t.external_id in (${list})`);
    for (const { external_id, created, ...r } of own) out.set(external_id, { at: new Date(created), ...r });
    const linked = await db
      .select({
        externalId: transactionAliases.externalId,
        at: transactionAliases.createdAt,
        settled: transactions.wasPending,
        shared: sql<boolean>`${transactions.externalId} <> ${`merge:${feed.id}:`} || ${transactionAliases.externalId}
          or exists (select 1 from transaction_aliases l where l.transaction_id = ${transactions.id} and l.account_id <> ${feed.id}::uuid)`,
      })
      .from(transactionAliases)
      .innerJoin(transactions, eq(transactions.id, transactionAliases.transactionId))
      .where(and(eq(transactionAliases.accountId, feed.id), inArray(transactionAliases.externalId, ids)));
    for (const { externalId, ...r } of linked) if (!out.has(externalId)) out.set(externalId, r);
  }
  return out;
}

/** Which of these posted transactions another feed of the group has already, at exactly that amount and without this feed's id. */
async function knownElsewhere(db: DbOrTx, feed: Feed, said: FeedReport[]): Promise<Set<number>> {
  const days = said.flatMap((t) => (t.pending ? [] : [t.date, t.authorizedDate ?? t.date])).sort();
  if (!days.length) return new Set();
  const theirs = await rowsOfOtherFeeds(db, feed, addDays(days[0], -MERGE_MATCH_WINDOW_DAYS), addDays(days[days.length - 1], MERGE_MATCH_WINDOW_DAYS));
  const posted = theirs.filter((r) => r.status !== "pending").map(asCandidate);
  if (!posted.length) return new Set();
  const names = await namesSeenTogether(db, feed.id, feed.mergedIntoId ?? feed.id, said.map((t) => t.merchantKey), posted.flatMap((r) => r.merchantKey || []));
  return new Set([...matchTransactions(said, posted, names).matches.keys()].filter((i) => !said[i].pending));
}

/**
 * The result with every stored pending charge that is no longer listed told as replaced or removed. One a person worked on
 * waits for its posted row as long as that may still come (`PENDING_POSTS_WITHIN_DAYS`), so a day between the two doesn't
 * lose the notes.
 */
export async function settlePending(tx: DbOrTx, feeds: Feed[], result: SyncResult, today: ISODate): Promise<Pick<SyncResult, "transactions"> & { removed: string[] }> {
  const removed = [...(result.removedTransactionExternalIds ?? [])];
  const complete = new Set(result.pendingListedFor ?? []);
  const asked = feeds.filter((f) => complete.has(f.externalId));
  const pending = await storedPending(tx, asked.map((f) => f.id));
  if (!pending.length) return { transactions: result.transactions, removed };

  const replaces = new Map<NormalizedTransaction, string>();
  for (const feed of asked) {
    const listed = result.transactions.filter((t) => t.accountExternalId === feed.externalId);
    const now = new Set(listed.map((t) => t.externalId));
    const gone = pending.filter((p) => p.accountId === feed.id && !now.has(p.externalId));
    if (!gone.length) continue;
    const since = await storedSince(tx, feed, [...now]);
    // Rows already here can only be the charge posted if they came after it and no other one became them; one still pending has a
    // row of its own.
    const open = listed.filter((t) => !t.replacesExternalId && !(since.has(t.externalId) && (t.pending || since.get(t.externalId)!.settled)));
    const said = open.map((t) => reportOf(t, feed.invertSign ? -t.amountCents : t.amountCents, feed.currency));
    const goneById = new Map(gone.map((p) => [p.externalId, p]));
    const matches = matchPending(
      gone.map((p) => ({ ...p, id: p.externalId })),
      said,
      {
        could: (id, i) => (since.get(open[i].externalId)?.at.getTime() ?? Infinity) > goneById.get(id)!.createdAt.getTime(),
        before: new Set(open.flatMap((t, i) => (since.has(t.externalId) ? [i] : []))),
        elsewhere: new Set([...(await knownElsewhere(tx, feed, said)), ...open.flatMap((t, i) => (since.get(t.externalId)?.shared ? [i] : []))]),
      },
    );
    for (const [i, id] of matches) replaces.set(open[i], id);
    const became = new Set(matches.values());
    removed.push(...gone.filter((p) => became.has(p.externalId) || !p.touched || addDays(p.date, PENDING_POSTS_WITHIN_DAYS) < today).map((p) => p.externalId));
  }
  return { transactions: result.transactions.map((t) => (replaces.has(t) ? { ...t, replacesExternalId: replaces.get(t) } : t)), removed };
}
