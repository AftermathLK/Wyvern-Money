import { asc, eq, sql, type SQL } from "drizzle-orm";
import { addDays, todayISO, type ISODate } from "@/lib/dates";
import { db, type DbOrTx } from "@/lib/db";
import { households } from "@/lib/db/schema";
import { SAME_STATEMENT_DAYS } from "@/lib/import/overlap";

/**
 * Ledger integrity (cron-safe, read-only): plain SQL over each household's transactions, splits,
 * transfer pairs, import batches, statements and balances. `fail` checks are rules the app keeps on
 * every write, so any hit is a bug or damage; `warn` checks are things worth a look (a file imported
 * twice, a date that hasn't happened). Results are counts and, on request, a few row ids: never
 * amounts, descriptions or names of accounts. `scripts/check-ledger-integrity.ts` prints them.
 */
export type IntegritySeverity = "fail" | "warn";

export interface IntegrityCheck {
  id: string;
  label: string;
  severity: IntegritySeverity;
  /** Rows (or pairs, or groups: see the label) that hit. */
  count: number;
  /** Up to `SAMPLE_IDS` of them: transaction, account or batch ids. */
  sample: string[];
}

export interface HouseholdIntegrity {
  householdId: string;
  name: string;
  today: ISODate;
  checks: IntegrityCheck[];
}

export const SAMPLE_IDS = 10;
/** A row dated this many days after the household's today is in the future (a bank a zone east may be a day ahead). */
export const FUTURE_GRACE_DAYS = 1;
/** Pending this long, a charge should have posted or dropped off. */
export const STALE_PENDING_DAYS = 30;
/** Before this, a date is a typo or a parsing slip. */
export const EARLIEST_PLAUSIBLE: ISODate = "1990-01-01";
/** An alert row and a bank row this close, same account and amount, may be one purchase twice. */
export const ALERT_DOUBLE_DAYS = 3;

interface CheckSpec {
  id: string;
  label: string;
  severity: IntegritySeverity;
  /** Selects one text column `id` per hit for household `h`, `today` its day. */
  hits: (h: string, today: ISODate) => SQL;
}

/** A row's id as its feed or file gave it: a merged feed's rows carry `merge:<feed>:` in front (once per merge). */
const baseId = (alias: string) => sql.raw(`regexp_replace(${alias}.external_id, '^(merge:[0-9a-fA-F-]+:)+', '')`);
/** Synced rows: not a CSV/PDF import, not a plan statement's row, not entered by hand, not from an alert email (a merged feed's included). */
const SYNCED = sql`(${baseId("t")} not like 'csv:%' and ${baseId("t")} not like 'plan:%' and ${baseId("t")} not like 'manual:%' and ${baseId("t")} not like 'email:%')`;
/** An import's statement closing (PDF), else its newest row: the day two imports are told apart by. */
const closingOf = (alias: string) => sql.raw(`coalesce(${alias}.details->>'closing', ${alias}.details->>'to')`);
/** Balance copies: a hand entry or an alert moves them; a recorded balance on the entry's day stays as it was. */
const COPY_SOURCES = sql`('cron', 'sync', 'seed', 'derived')`;

const CHECKS: CheckSpec[] = [
  // ---- splits ---------------------------------------------------------------------------------
  {
    id: "split-sum",
    label: "split transactions whose parts don't add up to the amount (or have none)",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.is_split
        and t.amount_cents <> coalesce((select sum(s.amount_cents) from transaction_splits s where s.transaction_id = t.id), 0)`,
  },
  {
    id: "split-parts-unsplit",
    label: "transactions with split parts that aren't marked split",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and not t.is_split
        and exists (select 1 from transaction_splits s where s.transaction_id = t.id)`,
  },
  {
    id: "split-parts-shape",
    label: "split transactions with fewer than two parts, or a part of zero or of the other sign",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.is_split
        and ((select count(*) from transaction_splits s where s.transaction_id = t.id) < 2
          or exists (select 1 from transaction_splits s where s.transaction_id = t.id
            and (s.amount_cents = 0 or sign(s.amount_cents) <> sign(t.amount_cents))))`,
  },
  {
    id: "split-transfer",
    label: "split transactions that are also a transfer or linked to one",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.is_split and (t.is_transfer or t.transfer_pair_id is not null)`,
  },
  {
    id: "split-with-category",
    label: "split transactions that also carry a category",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.is_split and t.category_id is not null`,
  },
  // ---- transfers -----------------------------------------------------------------------------
  {
    id: "transfer-one-sided",
    label: "transfer links that don't point back",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.transfer_pair_id is not null
        and not exists (select 1 from transactions p where p.id = t.transfer_pair_id and p.transfer_pair_id = t.id)`,
  },
  {
    id: "transfer-mismatch",
    label: "linked transfer pairs that don't cancel (amounts, currency or one account)",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      join transactions p on p.id = t.transfer_pair_id and p.transfer_pair_id = t.id
      where t.household_id = ${h}::uuid and t.id < p.id
        and (t.amount_cents + p.amount_cents <> 0 or t.currency <> p.currency or t.account_id = p.account_id)`,
  },
  {
    id: "transfer-pair-state",
    label: "linked transfer sides not marked as transfers, still pending, split, or of zero",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.transfer_pair_id is not null
        and (not t.is_transfer or t.status = 'pending' or t.is_split or t.amount_cents = 0)`,
  },
  // ---- merged feeds ---------------------------------------------------------------------------
  {
    id: "feed-sharing",
    label: "merged feeds open to someone their account isn't open to, or to be edited where the account is only to be viewed",
    severity: "fail",
    hits: (h) => sql`
      select f.id::text as id from accounts f
      join accounts k on k.id = f.merged_into_id
      where f.household_id = ${h}::uuid and f.visibility = 'shared'
        and (k.visibility = 'personal' or exists (
          select 1 from account_members m
          left join account_members km on km.account_id = k.id and km.user_id = m.user_id
          where m.account_id = f.id and m.access_level <> 'owner'
            and (km.user_id is null or (km.access_level = 'viewer' and m.access_level = 'editor'))))`,
  },
  // ---- other households, statements, undone imports ------------------------------------------
  {
    id: "outside-household",
    label: "transactions or split parts pointing at another household's account, category, partner, import or statement",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      left join accounts a on a.id = t.account_id
      left join categories c on c.id = t.category_id
      left join transactions p on p.id = t.transfer_pair_id
      left join import_batches b on b.id = t.import_batch_id
      left join reconciliations r on r.id = t.reconciliation_id
      where t.household_id = ${h}::uuid
        and (a.household_id <> t.household_id or c.household_id <> t.household_id or p.household_id <> t.household_id
          or b.household_id <> t.household_id or r.household_id <> t.household_id)
      union
      select s.transaction_id::text from transaction_splits s
      join transactions t on t.id = s.transaction_id
      join categories c on c.id = s.category_id
      where t.household_id = ${h}::uuid and c.household_id <> t.household_id
      union
      select t.id::text from transactions t
      join users u on u.id = t.user_modified_by
      where t.household_id = ${h}::uuid and u.household_id <> t.household_id`,
  },
  {
    id: "outside-household-links",
    label: "statements, account members, receipts, expected refunds or merged feeds' links tied to another household's rows",
    severity: "fail",
    hits: (h) => sql`
      select r.id::text as id from reconciliations r
      join accounts a on a.id = r.account_id
      where r.household_id = ${h}::uuid and a.household_id <> r.household_id
      union
      select m.account_id::text || ':' || m.user_id::text from account_members m
      join accounts a on a.id = m.account_id
      join users u on u.id = m.user_id
      where a.household_id = ${h}::uuid and u.household_id <> a.household_id
      union
      select x.id::text from transaction_receipts x
      join transactions t on t.id = x.transaction_id
      where (x.household_id = ${h}::uuid or t.household_id = ${h}::uuid) and x.household_id <> t.household_id
      union
      select e.id::text from expected_refunds e
      join transactions t on t.id = e.transaction_id
      left join transactions d on d.id = e.received_transaction_id
      where (e.household_id = ${h}::uuid or t.household_id = ${h}::uuid)
        and (e.household_id <> t.household_id or d.household_id <> e.household_id)
      union
      select l.account_id::text || ':' || l.transaction_id::text from transaction_aliases l
      join accounts a on a.id = l.account_id
      join transactions t on t.id = l.transaction_id
      left join import_batches b on b.id = l.import_batch_id
      where (l.household_id = ${h}::uuid or t.household_id = ${h}::uuid)
        and (a.household_id <> l.household_id or t.household_id <> l.household_id or b.household_id <> l.household_id)`,
  },
  {
    id: "statement-sum",
    label: "locked statements whose rows don't take the opening balance to the closing one",
    severity: "fail",
    hits: (h) => sql`
      select r.id::text as id from reconciliations r
      where r.household_id = ${h}::uuid
        and r.opening_balance_cents + coalesce((select sum(t.amount_cents) from transactions t where t.reconciliation_id = r.id), 0)
          <> r.closing_balance_cents`,
  },
  {
    id: "locked-elsewhere",
    label: "transactions in a locked statement of another account, or still pending",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      join reconciliations r on r.id = t.reconciliation_id
      where t.household_id = ${h}::uuid and (r.account_id <> t.account_id or t.status = 'pending')`,
  },
  {
    id: "plan-rows-outside-plan-import",
    label: "retirement plan statement rows (plan:) that belong to no plan import",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      left join import_batches b on b.id = t.import_batch_id
      where t.household_id = ${h}::uuid and ${baseId("t")} like 'plan:%' and (b.id is null or b.kind <> 'plan')`,
  },
  {
    id: "undone-import-rows",
    label: "transactions still belonging to an import that was undone",
    severity: "fail",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      join import_batches b on b.id = t.import_batch_id
      where t.household_id = ${h}::uuid and b.undone_at is not null`,
  },
  // ---- dates -----------------------------------------------------------------------------------
  {
    id: "future-dated",
    label: `transactions dated after today (+${FUTURE_GRACE_DAYS} day)`,
    severity: "warn",
    hits: (h, today) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.date > ${addDays(today, FUTURE_GRACE_DAYS)}::date`,
  },
  {
    id: "implausibly-old",
    label: `transactions dated before ${EARLIEST_PLAUSIBLE}`,
    severity: "warn",
    hits: (h) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.date < ${EARLIEST_PLAUSIBLE}::date`,
  },
  {
    id: "left-by-a-feed",
    label: "transactions of a merged feed left in the account after it was taken out again",
    severity: "warn",
    // A locked statement's rows stay on purpose, and a removed connection's stay with the account that lived on.
    hits: (h) => sql`
      select t.id::text as id from transactions t
      join accounts f on f.id::text = split_part(t.external_id, ':', 2) and f.id <> t.account_id and f.merged_into_id is distinct from t.account_id
      where t.household_id = ${h}::uuid and t.external_id like 'merge:%' and t.reconciliation_id is null
        and not exists (select 1 from transaction_aliases l where l.transaction_id = t.id and l.account_id <> f.id)`,
  },
  {
    id: "stale-pending",
    label: `pending transactions older than ${STALE_PENDING_DAYS} days`,
    severity: "warn",
    hits: (h, today) => sql`
      select t.id::text as id from transactions t
      where t.household_id = ${h}::uuid and t.status = 'pending' and t.date < ${addDays(today, -STALE_PENDING_DAYS)}::date`,
  },
  {
    id: "future-balances",
    label: `accounts with a balance recorded after today (+${FUTURE_GRACE_DAYS} day)`,
    severity: "warn",
    hits: (h, today) => sql`
      select distinct s.account_id::text as id from account_balance_snapshots s
      join accounts a on a.id = s.account_id
      where a.household_id = ${h}::uuid and s.snapshot_date > ${addDays(today, FUTURE_GRACE_DAYS)}::date`,
  },
  {
    id: "today-balance-differs",
    label: "accounts whose current balance differs from the balance recorded for today",
    severity: "warn",
    hits: (h, today) => sql`
      select a.id::text as id from accounts a
      join account_balance_snapshots s on s.account_id = a.id and s.snapshot_date = ${today}::date
      where a.household_id = ${h}::uuid and not a.is_archived and a.merged_into_id is null
        and s.source <> 'derived' and s.balance_cents <> a.current_balance_cents
        -- A balance recorded today (a statement, an alert, a count) stays when an entry or alert of today comes in
        -- after it: the current balance moves and the recorded one rightly doesn't.
        and not (s.source not in ${COPY_SOURCES} and exists (
          select 1 from transactions t
          where t.account_id = a.id and t.date = ${today}::date and t.created_at > s.updated_at
            and (${baseId("t")} like 'manual:%' or ${baseId("t")} like 'email:%')))
        -- A synced account's current balance is the bank's of the moment, not the one a statement or file states for the day.
        and not (s.source in ('statement', 'import', 'email')
          and (a.provider <> 'manual' or exists (select 1 from accounts m where m.merged_into_id = a.id)))`,
  },
  // ---- possible doubles ------------------------------------------------------------------------
  {
    id: "imported-twice",
    label: "groups of identical imported rows (account, day, amount, description) from different imports of one period",
    severity: "warn",
    // Two statements whose closings are over a week apart are separate (`separateStatements`): the same purchase
    // twice on one day, one posted before the first closed and one after, is two purchases.
    hits: (h) => sql`
      select min(t.id::text) as id from transactions t
      join import_batches b on b.id = t.import_batch_id
      where t.household_id = ${h}::uuid and ${baseId("t")} like 'csv:%'
        and exists (
          select 1 from transactions u
          join import_batches c on c.id = u.import_batch_id
          where u.account_id = t.account_id and u.date = t.date and u.amount_cents = t.amount_cents
            and u.raw_description = t.raw_description and u.import_batch_id <> t.import_batch_id and ${baseId("u")} like 'csv:%'
            and not (${closingOf("b")} is not null and ${closingOf("c")} is not null
              and abs(${closingOf("b")}::date - ${closingOf("c")}::date) > ${SAME_STATEMENT_DAYS}::int))
      group by t.account_id, t.date, t.amount_cents, t.raw_description`,
  },
  {
    id: "import-and-feed",
    label: "imported rows (files and retirement plan statements) with a synced row of the same account, day and amount",
    severity: "warn",
    hits: (h) => sql`
      select i.id::text as id from transactions i
      where i.household_id = ${h}::uuid and (${baseId("i")} like 'csv:%' or ${baseId("i")} like 'plan:%')
        and exists (
          select 1 from transactions t
          where t.account_id = i.account_id and t.date = i.date and t.amount_cents = i.amount_cents
            and t.id <> i.id and ${SYNCED})`,
  },
  {
    id: "alert-and-bank",
    label: `unconfirmed alert-email rows with another row of the same account and amount within ${ALERT_DOUBLE_DAYS} days`,
    severity: "warn",
    hits: (h) => sql`
      select e.id::text as id from transactions e
      where e.household_id = ${h}::uuid and ${baseId("e")} like 'email:%' and e.status <> 'reconciled'
        and exists (
          select 1 from transactions t
          where t.account_id = e.account_id and t.amount_cents = e.amount_cents and t.id <> e.id
            and ${baseId("t")} not like 'email:%'
            and t.date between e.date - ${ALERT_DOUBLE_DAYS}::int and e.date + ${ALERT_DOUBLE_DAYS}::int)`,
  },
];

async function runCheck(exec: DbOrTx, spec: CheckSpec, householdId: string, today: ISODate): Promise<IntegrityCheck> {
  const [row] = await exec.execute<{ n: number; sample: string[] | null }>(sql`
    with hits as (${spec.hits(householdId, today)})
    select (select count(*) from hits)::int as n,
           (select array_agg(id order by id) from (select id from hits order by id limit ${SAMPLE_IDS}) x) as sample`);
  return { id: spec.id, label: spec.label, severity: spec.severity, count: row?.n ?? 0, sample: row?.sample ?? [] };
}

/** Every household's checks (read-only), or one's; `exec` = a transaction to read in (tests), else the database. */
export async function runLedgerIntegrity(exec: DbOrTx = db, householdId?: string): Promise<HouseholdIntegrity[]> {
  const list = await exec
    .select({ id: households.id, name: households.name, timezone: households.timezone })
    .from(households)
    .where(householdId ? eq(households.id, householdId) : undefined)
    .orderBy(asc(households.createdAt));
  const out: HouseholdIntegrity[] = [];
  for (const h of list) {
    const today = todayISO(h.timezone);
    const checks: IntegrityCheck[] = [];
    for (const spec of CHECKS) checks.push(await runCheck(exec, spec, h.id, today));
    out.push({ householdId: h.id, name: h.name, today, checks });
  }
  return out;
}

/** 1 when a rule the app keeps on every write is broken anywhere, else 0 (warnings don't fail). */
export function integrityExitCode(reports: readonly HouseholdIntegrity[]): 0 | 1 {
  return reports.some((r) => r.checks.some((c) => c.severity === "fail" && c.count > 0)) ? 1 : 0;
}

/** The ids of every check, in order (for the script's help and tests). */
export const LEDGER_CHECK_IDS = CHECKS.map((c) => c.id);
