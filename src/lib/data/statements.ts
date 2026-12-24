import { sql } from "drizzle-orm";
import { getAccountAccess, listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, dayLabel, type ISODate } from "@/lib/dates";
import { db, type DbOrTx } from "@/lib/db";
import type { AccountClass } from "@/lib/db/schema/enums";
import {
  BEFORE_PERIOD_DAYS,
  defaultPeriod,
  lastRowDate,
  MAX_STATEMENT_ROWS,
  monthBefore,
  openingFromPrevious,
  periodProblem,
  preTicked,
  RECONCILE_CLASSES,
  type StatementRow,
  waitingBefore,
} from "@/lib/finance/reconcile";
import { toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";

/**
 * Accounts → Statements: each checking, savings, cash and card account's locked statements, the PDF statements
 * imported into it that can be locked, and the reconcile view's rows. Balances here are as stored (a card's owed
 * amount negative); the page prints them as the statement does (`storedToPrinted`).
 */

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const nameOf = (a: Pick<AccessibleAccount, "customName" | "name">) => a.customName || a.name;
const ids = (list: string[]) =>
  sql.join(
    list.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

export interface LockedStatement {
  id: string;
  periodStart: ISODate;
  closingDate: ISODate;
  openingCents: Cents;
  closingCents: Cents;
  rows: number;
  fromPdf: boolean;
  lockedBy: string | null;
  lockedAt: string;
  /** Only the newest statement of an account can be unlocked (the next one starts where it closed). */
  newest: boolean;
}

export interface PdfStatement {
  batchId: string;
  periodStart: ISODate | null;
  closingDate: ISODate;
  openingCents: Cents | null;
  closingCents: Cents | null;
  rows: number;
  /** Both balances are known and it follows the last locked statement: it can be locked in one click. */
  ready: boolean;
  /** An older PDF statement of the account waits to be locked first. */
  waits: boolean;
  /** Why it can't be locked in one click (it can still be reconciled by hand). */
  note: string | null;
}

export interface StatementAccount {
  id: string;
  name: string;
  institution: string | null;
  mask: string | null;
  accountClass: AccountClass;
  currency: string;
  visibility: "personal" | "shared";
  editable: boolean;
  statements: LockedStatement[];
  pdfs: PdfStatement[];
}

export interface StatementsPageData {
  accounts: StatementAccount[];
}

type ReconRow = {
  id: string;
  account_id: string;
  period_start: string;
  closing_date: string;
  opening: string;
  closing: string;
  batch: string | null;
  locked_by: string | null;
  locked_at: string;
  n: string;
}

async function statementsOf(accountIds: string[]): Promise<Map<string, LockedStatement[]>> {
  const out = new Map<string, LockedStatement[]>();
  if (!accountIds.length) return out;
  const rows = await db.execute<ReconRow>(sql`
    select r.id, r.account_id::text as account_id, r.period_start::text as period_start, r.closing_date::text as closing_date,
      r.opening_balance_cents::text as opening, r.closing_balance_cents::text as closing, r.import_batch_id::text as batch,
      u.display_name as locked_by, r.created_at::text as locked_at,
      (select count(*) from transactions t where t.reconciliation_id = r.id)::text as n
    from reconciliations r left join users u on u.id = r.locked_by_user_id
    where r.account_id in (${ids(accountIds)})
    order by r.closing_date desc
  `);
  for (const r of rows) {
    const list = out.get(r.account_id) ?? [];
    list.push({
      id: r.id,
      periodStart: r.period_start,
      closingDate: r.closing_date,
      openingCents: toCents(r.opening),
      closingCents: toCents(r.closing),
      rows: Number(r.n),
      fromPdf: !!r.batch,
      lockedBy: r.locked_by,
      lockedAt: r.locked_at,
      newest: list.length === 0,
    });
    out.set(r.account_id, list);
  }
  return out;
}

/** A PDF statement import's period and printed balances (as stored), from the batch, or for older imports its snapshots. */
export interface PdfFacts {
  batchId: string;
  accountId: string;
  periodStart: ISODate | null;
  closingDate: ISODate;
  openingCents: Cents | null;
  closingCents: Cents | null;
  rows: number;
}

type BatchRow = {
  id: string;
  account: string;
  closing: string;
  opening_bal: { date?: unknown; cents?: unknown } | null;
  closing_bal: { date?: unknown; cents?: unknown } | null;
  dates: unknown;
  n: string;
}

const point = (v: { date?: unknown; cents?: unknown } | null): { date: ISODate; cents: Cents } | null =>
  v && typeof v.date === "string" && ISO_RE.test(v.date) && typeof v.cents === "number" && Number.isSafeInteger(v.cents)
    ? { date: v.date, cents: v.cents }
    : null;

/** PDF statement imports into these accounts that aren't undone and aren't locked yet. `batchId` = just that one. */
export async function pdfStatements(tx: DbOrTx, householdId: string, accountIds: string[], batchId?: string): Promise<PdfFacts[]> {
  if (!accountIds.length) return [];
  const rows = await tx.execute<BatchRow>(sql`
    select b.id::text as id, coalesce(b.details->'statement'->>'accountId', b.account_id::text) as account,
      b.details->>'closing' as closing, b.details->'statement'->'opening' as opening_bal,
      b.details->'statement'->'closing' as closing_bal, b.details->'statement'->'dates' as dates,
      (select count(*) from transactions t where t.import_batch_id = b.id)::text as n
    from import_batches b
    where b.household_id = ${householdId}::uuid and b.undone_at is null and b.kind = 'transactions'
      and lower(coalesce(b.file_name, '')) like '%.pdf'
      and b.details->>'closing' ~ '^\\d{4}-\\d{2}-\\d{2}$'
      and coalesce(b.details->'statement'->>'accountId', b.account_id::text) in (${sql.join(
        accountIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      and not exists (select 1 from reconciliations r where r.import_batch_id = b.id)
      ${batchId ? sql`and b.id = ${batchId}::uuid` : sql``}
    order by b.details->>'closing' desc
    limit 200
  `);
  const out: PdfFacts[] = [];
  const old: { facts: PdfFacts; dates: string[] }[] = [];
  for (const r of rows) {
    const opening = point(r.opening_bal);
    const closing = point(r.closing_bal);
    const facts: PdfFacts = {
      batchId: r.id,
      accountId: r.account,
      periodStart: opening ? addDays(opening.date, 1) : null,
      closingDate: r.closing,
      openingCents: opening?.cents ?? null,
      closingCents: closing && closing.date === r.closing ? closing.cents : null,
      rows: Number(r.n),
    };
    out.push(facts);
    // Imported before the balances were kept with the batch: the ones it recorded are its statement snapshots.
    const dates = Array.isArray(r.dates) ? r.dates.filter((d): d is string => typeof d === "string" && ISO_RE.test(d)) : [];
    if (!r.closing_bal && dates.length) old.push({ facts, dates });
  }
  for (const { facts, dates } of old) {
    const snaps = await tx.execute<{ d: string; c: string }>(sql`
      select snapshot_date::text as d, balance_cents::text as c from account_balance_snapshots
      where account_id = ${facts.accountId}::uuid and source = 'statement'
        and snapshot_date in (${sql.join(
          dates.map((d) => sql`${d}::date`),
          sql`, `,
        )})
    `);
    for (const s of snaps) {
      if (s.d === facts.closingDate) facts.closingCents = toCents(s.c);
      else if (s.d < facts.closingDate && !facts.periodStart) {
        facts.periodStart = addDays(s.d, 1);
        facts.openingCents = toCents(s.c);
      }
    }
  }
  // A statement that opened on the day the one before it closed recorded no opening of its own (that day already held
  // a balance): it opens at the closing of the statement right before it.
  const unknown = out.filter((f) => f.openingCents === null || !f.periodStart);
  if (unknown.length) {
    const earlier = await statementClosings(tx, householdId, [...new Set(unknown.map((f) => f.accountId))]);
    for (const f of unknown) {
      const from = openingFromPrevious(earlier.get(f.accountId) ?? [], f.closingDate);
      if (!from) continue;
      f.periodStart = from.periodStart;
      f.openingCents = from.openingCents;
    }
  }
  return out;
}

/**
 * Every statement closing of these accounts the app knows: PDF statement imports that aren't undone (their closing
 * balance as kept with the import, else the statement balance recorded on that day; null when neither) and locked
 * statements.
 */
async function statementClosings(
  tx: DbOrTx,
  householdId: string,
  accountIds: string[],
): Promise<Map<string, { closingDate: ISODate; closingCents: Cents | null }[]>> {
  const rows = await tx.execute<{ account: string; closing: string; cents: string | null }>(sql`
    select coalesce(b.details->'statement'->>'accountId', b.account_id::text) as account, b.details->>'closing' as closing,
      coalesce(
        case when b.details->'statement'->'closing'->>'date' = b.details->>'closing'
          and jsonb_typeof(b.details->'statement'->'closing'->'cents') = 'number'
          then b.details->'statement'->'closing'->>'cents' end,
        (select s.balance_cents::text from account_balance_snapshots s
          where s.account_id = coalesce(b.details->'statement'->>'accountId', b.account_id::text)::uuid
            and s.snapshot_date = (b.details->>'closing')::date and s.source = 'statement')
      ) as cents
    from import_batches b
    where b.household_id = ${householdId}::uuid and b.undone_at is null and b.kind = 'transactions'
      and lower(coalesce(b.file_name, '')) like '%.pdf'
      and b.details->>'closing' ~ '^\\d{4}-\\d{2}-\\d{2}$'
      and coalesce(b.details->'statement'->>'accountId', b.account_id::text) in (${sql.join(
        accountIds.map((id) => sql`${id}`),
        sql`, `,
      )})
    union all
    select r.account_id::text, r.closing_date::text, r.closing_balance_cents::text
    from reconciliations r where r.account_id in (${ids(accountIds)})
  `);
  const out = new Map<string, { closingDate: ISODate; closingCents: Cents | null }[]>();
  for (const r of rows) {
    const list = out.get(r.account) ?? [];
    list.push({ closingDate: r.closing, closingCents: r.cents === null ? null : toCents(r.cents) });
    out.set(r.account, list);
  }
  return out;
}

/** Why a PDF statement can't be locked in one click, or null when it can. */
function pdfNote(p: PdfFacts, last: LockedStatement | undefined, earlier: ISODate | null): string | null {
  if (p.openingCents === null || p.closingCents === null || !p.periodStart) return "Its balances weren't recorded when it was imported.";
  if (earlier) return `Lock the statement closing ${dayLabel(earlier, true)} first: statements lock in order.`;
  if (last && p.periodStart !== addDays(last.closingDate, 1)) return "It doesn't start the day after the last locked statement.";
  if (last && p.openingCents !== last.closingCents) return "Its opening balance isn't the last locked statement's closing balance.";
  return null;
}

export async function getStatementsPageData(auth: AuthContext, scope: Scope): Promise<StatementsPageData> {
  const accounts = (await listAccessibleAccounts(auth, scope)).filter(
    (a) => RECONCILE_CLASSES.has(a.accountClass) && !a.isArchived && !a.isHidden,
  );
  const accountIds = accounts.map((a) => a.id);
  const [statements, pdfs] = await Promise.all([statementsOf(accountIds), pdfStatements(db, auth.user.householdId, accountIds)]);
  return {
    accounts: accounts.map((a) => {
      const list = statements.get(a.id) ?? [];
      const last = list[0];
      const waiting = pdfs.filter((p) => p.accountId === a.id && (!last || p.closingDate > last.closingDate));
      return {
        id: a.id,
        name: nameOf(a),
        institution: a.institutionName,
        mask: a.mask,
        accountClass: a.accountClass,
        currency: a.currency,
        visibility: a.visibility,
        editable: a.accessLevel !== "viewer",
        statements: list,
        pdfs: waiting.map((p) => {
            const earlier = waitingBefore(
              waiting.map((w) => w.closingDate),
              last?.closingDate ?? null,
              p.closingDate,
            );
            const note = pdfNote(p, last, earlier);
            return { ...p, ready: !note, waits: !!earlier, note };
          }),
      };
    }),
  };
}

// -------------------------------------------------------------------------------------------------
// The reconcile view
// -------------------------------------------------------------------------------------------------

export interface ReconcileRow extends StatementRow {
  payee: string;
}

type TxRowSql = {
  id: string;
  date: string;
  amount: string;
  status: string;
  payee: string | null;
  raw: string;
  batch: string | null;
  pdf_closing: string | null;
}

/** The rows a statement of `accountId` over this period may list: unlocked, from 60 days before it to 10 after. */
export async function statementRows(tx: DbOrTx, accountId: string, periodStart: ISODate, closingDate: ISODate): Promise<{ rows: ReconcileRow[]; truncated: boolean }> {
  const rows = await tx.execute<TxRowSql>(sql`
    select t.id::text as id, t.date::text as date, t.amount_cents::text as amount, t.status::text as status, t.payee,
      t.raw_description as raw, t.import_batch_id::text as batch,
      case when lower(coalesce(b.file_name, '')) like '%.pdf' and b.undone_at is null then coalesce(b.details->>'closing', b.details->>'to') end as pdf_closing
    from transactions t left join import_batches b on b.id = t.import_batch_id
    where t.account_id = ${accountId}::uuid and t.reconciliation_id is null
      and t.date between ${addDays(periodStart, -BEFORE_PERIOD_DAYS)}::date and ${lastRowDate(closingDate)}::date
    order by t.date asc, t.created_at asc, t.id asc
    limit ${MAX_STATEMENT_ROWS + 1}
  `);
  return {
    truncated: rows.length > MAX_STATEMENT_ROWS,
    rows: rows.slice(0, MAX_STATEMENT_ROWS).map((r) => ({
      id: r.id,
      date: r.date,
      amountCents: toCents(r.amount),
      pending: r.status === "pending",
      batchId: r.batch,
      pdfClosing: r.pdf_closing && ISO_RE.test(r.pdf_closing) ? r.pdf_closing : null,
      payee: r.payee?.trim() || r.raw,
    })),
  };
}

/** The account's newest locked statement (the next one starts the day after it closed, at its closing balance). */
export async function lastStatement(tx: DbOrTx, accountId: string): Promise<{ closingDate: ISODate; closingCents: Cents } | null> {
  const [r] = await tx.execute<{ d: string; c: string }>(sql`
    select closing_date::text as d, closing_balance_cents::text as c from reconciliations
    where account_id = ${accountId}::uuid order by closing_date desc limit 1
  `);
  return r ? { closingDate: r.d, closingCents: toCents(r.c) } : null;
}

export interface ReconcileData {
  account: { id: string; name: string; institution: string | null; mask: string | null; accountClass: AccountClass; currency: string; editable: boolean };
  previous: { closingDate: ISODate; closingCents: Cents } | null;
  periodStart: ISODate;
  closingDate: ISODate;
  /** As stored: the previous statement's closing balance, else a PDF statement's opening; null = typed. */
  openingCents: Cents | null;
  /** A PDF statement's closing balance; null = typed. */
  closingCents: Cents | null;
  batchId: string | null;
  rows: ReconcileRow[];
  ticked: string[];
  truncated: boolean;
  problem: string | null;
  today: ISODate;
}

/**
 * The reconcile view of an account the viewer can see (`null` when it isn't one a statement can be checked against).
 * Dates come from the address; a PDF statement (`batch`) gives its own period and balances.
 */
export async function getReconcileData(
  auth: AuthContext,
  input: { accountId: string; periodStart?: string; closingDate?: string; batchId?: string },
  today: ISODate,
): Promise<ReconcileData | null> {
  const access = await getAccountAccess(auth, input.accountId);
  const a = access?.account;
  if (!a || a.mergedIntoId || a.isArchived || !RECONCILE_CLASSES.has(a.accountClass)) return null;
  const previous = await lastStatement(db, a.id);
  const pdf = input.batchId ? (await pdfStatements(db, auth.user.householdId, [a.id], input.batchId))[0] : undefined;
  const fallback = defaultPeriod(previous?.closingDate ?? null, today);
  const givenClosing = pdf?.closingDate ?? (input.closingDate && ISO_RE.test(input.closingDate) ? input.closingDate : null);
  const closingDate = givenClosing ?? fallback.closingDate;
  // A closing without a start (a PDF statement that didn't say) probably covers the month up to it.
  const periodStart = previous
    ? addDays(previous.closingDate, 1)
    : (pdf?.periodStart ??
      (input.periodStart && ISO_RE.test(input.periodStart) ? input.periodStart : givenClosing ? monthBefore(givenClosing) : fallback.periodStart));
  const { rows, truncated } = await statementRows(db, a.id, periodStart, closingDate);
  return {
    account: {
      id: a.id,
      name: nameOf(a),
      institution: a.institutionName,
      mask: a.mask,
      accountClass: a.accountClass,
      currency: a.currency,
      editable: access.accessLevel !== "viewer",
    },
    previous,
    periodStart,
    closingDate,
    openingCents: previous ? previous.closingCents : (pdf?.openingCents ?? null),
    closingCents: pdf?.closingCents ?? null,
    batchId: pdf?.batchId ?? null,
    rows,
    ticked: preTicked(rows, { periodStart, closingDate, batchId: pdf?.batchId ?? null }),
    truncated,
    problem: periodProblem({ periodStart, closingDate, today, lastClosing: previous?.closingDate ?? null }),
    today,
  };
}
