import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { asActor } from "@/lib/db/actor";
import { MoneyError } from "@/lib/money";
import type { TransferVerdict } from "@/lib/db/schema";
import { transfersByRule } from "./categorize";

/**
 * Transfers: money moving between two of the household's own accounts (a card payment from
 * checking, savings → checking). Both sides get is_transfer = true and point at each other, so they
 * never count as income or spending.
 *
 * Automatic pairing: an outflow and an inflow of exactly opposite amounts in two different accounts
 * that one person may edit (as linking them by hand takes), dated within the household's match window
 * (default ±3 days). Two members' private accounts are never paired: equal amounts there are mostly
 * chance, and the pair would tell each of them about the other's row. Rows a person
 * flagged/unflagged themselves (transfer_user_set) and pairs a person dismissed are never touched.
 * Wider gaps (up to the suggestion window) and lone rows that read like a card payment are only
 * suggested, for a person (or the AI, as a suggestion) to review. Cron-safe.
 */
export const TRANSFER_WINDOW_DAYS = 3;
export const TRANSFER_SUGGEST_DAYS = 10;
export const TRANSFER_WINDOW_MAX = 7;
export const TRANSFER_SUGGEST_MAX = 31;

export interface TransferSettings {
  autoMatch: boolean;
  windowDays: number;
  suggestDays: number;
  aiAuto: boolean;
}

export async function loadTransferSettings(db: DbOrTx, householdId: string): Promise<TransferSettings> {
  const rows = await db.execute<{ auto: boolean; win: number; sug: number; ai: boolean }>(sql`
    select transfer_auto_match as auto, transfer_window_days as win, transfer_suggest_days as sug, transfer_ai_auto as ai
    from households where id = ${householdId}::uuid
  `);
  const r = rows[0];
  if (!r) return { autoMatch: true, windowDays: TRANSFER_WINDOW_DAYS, suggestDays: TRANSFER_SUGGEST_DAYS, aiAuto: true };
  const windowDays = Math.min(Math.max(Number(r.win), 0), TRANSFER_WINDOW_MAX);
  return { autoMatch: r.auto, windowDays, suggestDays: Math.min(Math.max(Number(r.sug), windowDays), TRANSFER_SUGGEST_MAX), aiAuto: r.ai };
}

/**
 * One person (`editor`, else anyone) may edit both accounts: owner of each, or an editor where it is shared (`accessConditions`
 * in `auth/access.ts`).
 */
const oneEditor = (a: string, b: string, editor?: string): SQL =>
  sql`exists (
    select 1 from account_members ma join accounts aa on aa.id = ma.account_id
    join account_members mb on mb.user_id = ma.user_id join accounts ab on ab.id = mb.account_id
    where ma.account_id = ${sql.raw(a)} and mb.account_id = ${sql.raw(b)}
      and (ma.access_level = 'owner' or (ma.access_level = 'editor' and aa.visibility = 'shared'))
      and (mb.access_level = 'owner' or (mb.access_level = 'editor' and ab.visibility = 'shared'))
      ${editor ? sql`and ma.user_id = ${editor}::uuid` : sql``}
  )`;

/**
 * Pair transfers automatically. Does nothing when the household turned auto-matching off, unless
 * `force` (a person pressing "Match now"). `since` is the earliest date of the new rows: a pair is
 * looked at when either side is on or after it, so a payment that lands after its checking side
 * (up to the window earlier) still finds it.
 *
 * The number it returns is told to whoever caused it, so it must not count what they can't see: `accounts` = only pairs
 * with a side in one of these (the accounts just changed), `editor` = only pairs whose two sides this person may edit.
 */
export async function detectTransfers(
  db: DbOrTx,
  householdId: string,
  opts: { since: string; force?: boolean; accounts?: readonly string[]; editor?: string },
): Promise<number> {
  if (opts.accounts && !opts.accounts.length) return 0;
  const settings = await loadTransferSettings(db, householdId);
  if (!settings.autoMatch && !opts.force) return 0;
  const touched = opts.accounts ? idList([...new Set(opts.accounts)]) : null;
  const win = settings.windowDays;
  const candidates = await db.execute<{ out_id: string; in_id: string; gap: number }>(sql`
    select o.id as out_id, i.id as in_id, abs(o.date - i.date) as gap
    from transactions o
    join transactions i
      on i.household_id = o.household_id
     and i.account_id <> o.account_id
     and i.amount_cents = -o.amount_cents
     and i.currency = o.currency
     and i.date between o.date - ${win}::int and o.date + ${win}::int
    where o.household_id = ${householdId}
      and o.amount_cents < 0
      and o.date >= ${opts.since}::date - ${win}::int
      and greatest(o.date, i.date) >= ${opts.since}::date
      and o.transfer_pair_id is null and i.transfer_pair_id is null
      and o.transfer_user_set = false and i.transfer_user_set = false
      and o.is_split = false and i.is_split = false
      and o.status <> 'pending' and i.status <> 'pending'
      and not exists (
        select 1 from transfer_reviews r
        where r.transaction_id = o.id and r.partner_id = i.id and r.verdict = 'dismissed'
      )
      ${touched ? sql`and (o.account_id in (${touched}) or i.account_id in (${touched}))` : sql``}
      and ${oneEditor("o.account_id", "i.account_id", opts.editor)}
    order by gap asc, o.date asc, o.id asc
    limit 5000
  `);

  const used = new Set<string>();
  const pairs: [string, string][] = [];
  for (const row of candidates) {
    if (used.has(row.out_id) || used.has(row.in_id)) continue;
    used.add(row.out_id);
    used.add(row.in_id);
    pairs.push([row.out_id, row.in_id]);
  }
  if (!pairs.length) return 0;
  // One database transaction, so the change history credits automatic matching (inside a caller's, its actor is put back).
  let linked = 0;
  await db.transaction((trx) =>
    asActor(trx, "auto", null, async () => {
      // Match only pairs that still qualify after we own both rows.
      const ids = sql.join([...used].map((id) => sql`${id}::uuid`), sql`, `);
      await trx.execute(sql`select id from transactions where id in (${ids}) order by id for update`);
      for (const [outId, inId] of pairs) {
        const [eligible] = await trx.execute(sql`
          select 1 from transactions o join transactions i on i.household_id = o.household_id
          where o.id = ${outId}::uuid and i.id = ${inId}::uuid and o.household_id = ${householdId}::uuid
            and i.account_id <> o.account_id and i.currency = o.currency
            and o.amount_cents < 0 and i.amount_cents = -o.amount_cents
            and abs(i.date - o.date) <= ${win}::int and greatest(o.date, i.date) >= ${opts.since}::date
            and o.transfer_pair_id is null and i.transfer_pair_id is null
            and not o.transfer_user_set and not i.transfer_user_set and not o.is_split and not i.is_split
            and o.status <> 'pending' and i.status <> 'pending'
            and not exists (select 1 from transfer_reviews r where r.transaction_id = o.id
              and r.partner_id = i.id and r.verdict = 'dismissed')
            and ${oneEditor("o.account_id", "i.account_id", opts.editor)}
        `);
        if (!eligible) continue;
        linked++;
        await trx.execute(sql`
          update transactions set
            is_transfer = true,
            needs_review = false,
            transfer_pair_id = case when id = ${outId}::uuid then ${inId}::uuid else ${outId}::uuid end,
            updated_at = now()
          where id in (${outId}::uuid, ${inId}::uuid)
        `);
      }
    }),
  );
  return linked;
}

/**
 * What rows (a query for them) become when their pairs go: unlinked, no automatic transfer any more, and back in review without a
 * category. One a person called a transfer, or that a rule calls one with or without a pair, stays one.
 */
async function release(trx: DbOrTx, rows: SQL) {
  const byRule = await transfersByRule(trx, rows);
  const stays = sql`(transfer_user_set or id in (select x::uuid from jsonb_array_elements_text(${JSON.stringify(byRule)}::text::jsonb) x))`;
  await trx.execute(sql`
    update transactions set
      transfer_pair_id = null,
      is_transfer = is_transfer and ${stays},
      needs_review = needs_review or (not ${stays} and category_id is null and not is_split),
      updated_at = now()
    where id in (${rows})`);
}

/**
 * Rows are going away, or are no transfer any more: the other sides of their pairs are let go, whichever way that came
 * about (a deleted account or connection, an import undone, a feed's removal, a flipped sign, "Not a transfer"). A partner
 * was a transfer only through its pair, so the automatic flag goes with it, in whoever's account it is: left on, it would
 * stay out of its owner's totals with nothing to show why. A choice a person made on it, or their rule makes, stays. Its change is credited to
 * automatic matching, which had made it one: its history may be another member's, who never hears who did what elsewhere.
 * `rows`: their ids, or a query for them. Called before they are deleted (the database only clears the link).
 */
export async function releasePartners(trx: DbOrTx, rows: string[] | SQL) {
  if (Array.isArray(rows) && !rows.length) return;
  const ids = Array.isArray(rows) ? sql.join(rows.map((id) => sql`${id}::uuid`), sql`, `) : rows;
  await asActor(trx, "auto", null, () => release(trx, sql`select p.id from transactions p where p.transfer_pair_id in (${ids}) and p.id not in (${ids})`));
}

/** The pairs these rows are in are dissolved for both sides, and the rows stay (their amount, sign or day changed). */
export async function dissolvePairsOf(trx: DbOrTx, rows: string[] | SQL) {
  if (Array.isArray(rows) && !rows.length) return;
  await releasePartners(trx, rows);
  const ids = Array.isArray(rows) ? sql.join(rows.map((id) => sql`${id}::uuid`), sql`, `) : rows;
  await release(trx, sql`select p.id from transactions p where p.transfer_pair_id is not null and p.id in (${ids})`);
}

/**
 * A row is no transfer after all (a person or a rule says so): its pair is dissolved for both sides. The caller holds both
 * rows' locks and sets this row's own flag.
 */
export async function dissolvePair(trx: DbOrTx, transactionId: string) {
  await releasePartners(trx, [transactionId]);
  await unpairTransfer(trx, transactionId);
}

/** Break a pair, leaving both rows' flags as they are. */
export async function unpairTransfer(db: DbOrTx, transactionId: string) {
  await db.execute(sql`
    update transactions set transfer_pair_id = null, updated_at = now()
    where id = ${transactionId}::uuid or transfer_pair_id = ${transactionId}::uuid
  `);
}

/**
 * Link two rows as one transfer, by a person (sticky: auto-matching leaves them alone). Callers
 * check access and that the two rows fit (different accounts, opposite amounts, unpaired).
 */
export async function linkTransferPair(db: DbOrTx, aId: string, bId: string, userId: string | null) {
  await db.execute(sql`select id from transactions where id in (${aId}::uuid, ${bId}::uuid) order by id for update`);
  const [fit] = await db.execute(sql`
    select 1 from transactions a join transactions b on a.household_id = b.household_id
    where a.id = ${aId}::uuid and b.id = ${bId}::uuid and a.account_id <> b.account_id
      and a.currency = b.currency and a.amount_cents <> 0 and a.amount_cents = -b.amount_cents
      and a.transfer_pair_id is null and b.transfer_pair_id is null and not a.is_split and not b.is_split
      and a.status <> 'pending' and b.status <> 'pending'
  `);
  if (!fit) throw new MoneyError("These transactions no longer form an unpaired, same-currency transfer.");
  await db.execute(sql`
    update transactions set
      is_transfer = true,
      transfer_user_set = true,
      needs_review = false,
      transfer_pair_id = case when id = ${aId}::uuid then ${bId}::uuid else ${aId}::uuid end,
      user_modified_at = now(),
      user_modified_by = ${userId}::uuid,
      updated_at = now()
    where id in (${aId}::uuid, ${bId}::uuid)
  `);
  // Verdicts about this pair, or about either row standing alone, no longer apply.
  await db.execute(sql`
    delete from transfer_reviews
    where (transaction_id in (${aId}::uuid, ${bId}::uuid) and partner_id is null)
       or (transaction_id = ${aId}::uuid and partner_id = ${bId}::uuid)
       or (transaction_id = ${bId}::uuid and partner_id = ${aId}::uuid)
  `);
}

/** Record a verdict on a pair (outflow first) or a single row. A person's "dismissed" always wins. */
export async function recordTransferVerdict(
  db: DbOrTx,
  householdId: string,
  transactionId: string,
  partnerId: string | null,
  verdict: TransferVerdict,
  userId: string | null,
) {
  await db.execute(sql`
    insert into transfer_reviews (household_id, transaction_id, partner_id, verdict, created_by_user_id)
    values (${householdId}::uuid, ${transactionId}::uuid, ${partnerId}::uuid, ${verdict}::transfer_verdict, ${userId}::uuid)
    on conflict (transaction_id, partner_id) do update
      set verdict = excluded.verdict, created_by_user_id = excluded.created_by_user_id, created_at = now()
      where transfer_reviews.verdict <> 'dismissed' or excluded.verdict = 'dismissed'
  `);
}

// ---------------------------------------------------------------------------------------------
// Suggestions (always for a given set of accounts: the caller's accessible ones, or the shared ones
// for the background AI run)
// ---------------------------------------------------------------------------------------------

/**
 * Bank wording for moves between own accounts (PostgreSQL regex, matched case-insensitively).
 * "transfer" also catches payments to other people (Zelle "transfer to …"), so these rows are only
 * ever suggested.
 */
export const TRANSFER_WORDING = String.raw`\y(transfer|xfer|tfr|trnsfr|autopay|auto[ -]?pay(ment)?|e-?pay(ment)?|crd ?(pmt|pymt|payment)|card ?(pmt|pymt|payment)|cc ?(pmt|pymt|payment)|credit ?card ?(pmt|pymt|payment)|loan ?(pmt|pymt|payment))\y`;
/** Wording of a payment received on a card or loan (as opposed to a refund). */
export const PAYMENT_WORDING = String.raw`\y(payment|pmt|pymt|paymnt|autopay|auto ?pay|thank you|epay|e-payment|ach)\y`;

export interface TxBrief {
  id: string;
  accountId: string;
  date: string;
  amountCents: number;
  payee: string;
  description: string;
}

export interface PairSuggestion {
  out: TxBrief;
  in: TxBrief;
  gap: number;
  verdict: TransferVerdict | null;
}

export interface SingleSuggestion extends TxBrief {
  verdict: TransferVerdict | null;
  /** Inflow on a card or loan account. */
  liability: boolean;
}

const idList = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/** A moment in raw SQL: the driver takes text there, a `Date` makes it throw. */
const moment = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/** Unpaired rows that may take part in a suggestion ("not a transfer" set by a person excluded). */
const open = (t: string): SQL => sql.raw(`
  ${t}.transfer_pair_id is null
  and not (${t}.transfer_user_set and not ${t}.is_transfer)
  and ${t}.is_split = false
  and ${t}.status <> 'pending'
`);

/**
 * Opposite, equal amounts in two of `accountIds`, up to `suggestDays` apart, neither side paired.
 * A row can appear in several suggestions (ambiguous matches); linking one removes the others.
 */
export async function findPairSuggestions(
  db: DbOrTx,
  householdId: string,
  accountIds: string[],
  opts: { suggestDays: number; limit?: number; unreviewedOnly?: boolean; createdAfter?: Date },
): Promise<PairSuggestion[]> {
  if (accountIds.length < 2) return [];
  const days = Math.min(Math.max(opts.suggestDays, 0), TRANSFER_SUGGEST_MAX);
  const ids = idList(accountIds);
  const rows = await db.execute<{
    o_id: string; o_acc: string; o_date: string; o_amt: string | number; o_payee: string; o_desc: string;
    i_id: string; i_acc: string; i_date: string; i_payee: string; i_desc: string;
    gap: number; verdict: TransferVerdict | null;
  }>(sql`
    select o.id as o_id, o.account_id as o_acc, o.date::text as o_date, o.amount_cents as o_amt, o.payee as o_payee, o.raw_description as o_desc,
           i.id as i_id, i.account_id as i_acc, i.date::text as i_date, i.payee as i_payee, i.raw_description as i_desc,
           abs(o.date - i.date) as gap, r.verdict
    from transactions o
    join transactions i
      on i.household_id = o.household_id
     and i.account_id <> o.account_id
     and i.amount_cents = -o.amount_cents
     and i.currency = o.currency
     and i.date between o.date - ${days}::int and o.date + ${days}::int
    left join transfer_reviews r on r.transaction_id = o.id and r.partner_id = i.id
    where o.household_id = ${householdId}::uuid
      and o.amount_cents < 0
      and o.account_id in (${ids}) and i.account_id in (${ids})
      and ${open("o")} and ${open("i")}
      and (r.verdict is null or r.verdict <> 'dismissed')
      ${opts.unreviewedOnly ? sql`and r.id is null` : sql``}
      ${opts.createdAfter ? sql`and (o.created_at > ${moment(opts.createdAfter)} or i.created_at > ${moment(opts.createdAfter)})` : sql``}
    order by (r.verdict = 'ai_match') desc nulls last, (r.verdict = 'ai_no_match') asc nulls first, o.date desc, gap asc, o.id
    limit ${Math.min(opts.limit ?? 200, 1000)}
  `);
  return rows.map((r) => {
    const amount = Number(r.o_amt);
    return {
      out: { id: r.o_id, accountId: r.o_acc, date: r.o_date, amountCents: amount, payee: r.o_payee, description: r.o_desc },
      in: { id: r.i_id, accountId: r.i_acc, date: r.i_date, amountCents: -amount, payee: r.i_payee, description: r.i_desc },
      gap: Number(r.gap),
      verdict: r.verdict,
    };
  });
}

/**
 * Lone rows that read like a move between own accounts (or that the AI flagged): bank wording, or a
 * payment received on a card/loan. `broad` (the AI's candidates) adds every inflow on a card or loan,
 * so the model can tell payments from refunds.
 */
export async function findLikelyTransfers(
  db: DbOrTx,
  householdId: string,
  accountIds: string[],
  liabilityIds: string[],
  opts: { limit?: number; unreviewedOnly?: boolean; createdAfter?: Date; broad?: boolean },
): Promise<SingleSuggestion[]> {
  if (!accountIds.length) return [];
  const liab = liabilityIds.length ? sql`t.account_id in (${idList(liabilityIds)})` : sql`false`;
  const rows = await db.execute<{
    id: string; account_id: string; date: string; amount_cents: string | number; payee: string; raw_description: string;
    verdict: TransferVerdict | null; liability: boolean;
  }>(sql`
    select t.id, t.account_id, t.date::text as date, t.amount_cents, t.payee, t.raw_description, r.verdict,
           (${liab} and t.amount_cents > 0) as liability
    from transactions t
    left join transfer_reviews r on r.transaction_id = t.id and r.partner_id is null
    where t.household_id = ${householdId}::uuid
      and t.account_id in (${idList(accountIds)})
      and ${open("t")}
      and t.is_transfer = false and t.transfer_user_set = false
      and (r.verdict is null or r.verdict <> 'dismissed')
      and (
        t.raw_description ~* ${TRANSFER_WORDING}
        or (${liab} and t.amount_cents > 0 and ${opts.broad ? sql`true` : sql`t.raw_description ~* ${PAYMENT_WORDING}`})
        or r.verdict = 'ai_transfer'
      )
      ${opts.unreviewedOnly ? sql`and r.id is null` : sql``}
      ${opts.createdAfter ? sql`and t.created_at > ${moment(opts.createdAfter)}` : sql``}
    order by t.date desc, t.id
    limit ${Math.min(opts.limit ?? 200, 1000)}
  `);
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    date: r.date,
    amountCents: Number(r.amount_cents),
    payee: r.payee,
    description: r.raw_description,
    verdict: r.verdict,
    liability: r.liability,
  }));
}
