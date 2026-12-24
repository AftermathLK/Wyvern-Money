import type { AccountClass, ConnectionStatus } from "@/lib/db/schema";
import { addDays, addMonths, daysInMonth, diffDays, monthEnd, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import { DERIVABLE_CLASSES, type DayAmount } from "@/lib/finance/balance-history";
import { sumCents } from "@/lib/money";

/**
 * Data coverage (pure, cron-safe): where an account's history comes from month by month, and what
 * looks missing. Three kinds of evidence:
 *
 * - Balance checks: between two consecutive *exact* balances (a statement's printed balances, CSV
 *   balance imports) the posted transactions must add up to the change, to the cent (a PDF
 *   statement's rows count on its closing date: see `statementDays`). A pass proves those days
 *   complete; a failure is a missing statement, missing rows or a wrong balance.
 * - Quiet months: a cash or card account with transactions before and after a month, but none and
 *   no real balance in it, probably lacks that month's statement.
 * - Derived balances below zero on checking, savings or cash: deposits are probably missing.
 *
 * Sync and cron balances are not exact (pending items, taken mid-day), so they never enter a check;
 * a month a feed delivered balances for is trusted rather than verified.
 */

/** `email`: recorded from a bank alert email and not yet confirmed by an imported statement. */
export type TxOrigin = "synced" | "statement" | "csv" | "manual" | "email";
export const TX_ORIGINS: readonly TxOrigin[] = ["synced", "statement", "csv", "manual", "email"];
const noCounts = (): Record<TxOrigin, number> => ({ synced: 0, statement: 0, csv: 0, manual: 0, email: 0 });

/** Balance sources that are exact end-of-day figures. */
export const EXACT_SOURCES: ReadonlySet<string> = new Set(["statement", "import"]);
/** Cash-like accounts where a balance below zero means missing deposits rather than an overdraft. */
export const NEGATIVE_CHECK_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>(["checking", "savings", "cash"]);
/** A feed that hasn't synced successfully for this long is stale. */
export const STALE_SYNC_HOURS = 72;
/** An imported account whose newest data is older than this probably has a newer statement waiting. */
export const STALE_IMPORT_DAYS = 35;

export interface ExactAnchor {
  date: ISODate;
  cents: number;
  source: string;
}

export interface CoverageInput {
  accountClass: AccountClass;
  today: ISODate;
  /** The months to report on, oldest first. */
  months: ISOMonth[];
  /** Posted transactions per month and origin. */
  monthCounts: { month: ISOMonth; origin: TxOrigin; count: number }[];
  firstTxDate: ISODate | null;
  lastTxDate: ISODate | null;
  /** First real (not derived) balance the account has. */
  firstBalanceDate: ISODate | null;
  /** Whether a connection feeds the account (its own or one merged into it). */
  fed: boolean;
  /** The sources of the real (not derived) balances in each month, distinct pairs. */
  balanceSources: { month: ISOMonth; source: string }[];
  /** Posted transactions summed per day; needed for cash and card accounts only. */
  daily: DayAmount[];
  /** Statement and CSV-import balances, any order. */
  exactAnchors: ExactAnchor[];
  /** Derived balances below zero (any order). */
  negativeDerived: DayAmount[];
}

export interface BalanceCheck {
  /** The earlier balance; the check covers the days after it up to and including `to`. */
  from: ExactAnchor;
  to: ExactAnchor;
  /** Posted transactions between them. */
  movedCents: number;
  /** `to − (from + moved)`: zero when it adds up. */
  differenceCents: number;
}

export type CellKind = TxOrigin | "balances" | "empty" | "before";
export type CellIssue = "break" | "negative" | "gap";

export interface CoverageCell {
  month: ISOMonth;
  /** Where most of the month's transactions came from; `balances` = real balances only; `empty` = nothing. */
  kind: CellKind;
  counts: Record<TxOrigin, number>;
  hasBalances: boolean;
  /** Days of the month inside the account's history, up to today. */
  checkableDays: number;
  /** Of those, days a passing balance check proves complete. */
  verifiedDays: number;
  /** The most serious problem touching this month. */
  issue: CellIssue | null;
}

export type CoverageIssue =
  | { kind: "break"; check: BalanceCheck; quietMonths: ISOMonth[] }
  | { kind: "gap"; fromMonth: ISOMonth; toMonth: ISOMonth }
  | { kind: "negative"; from: ISODate; to: ISODate; lowestCents: number; lowestDate: ISODate };

export interface CoverageResult {
  /** Where the account's history starts: its first transaction, else its first real balance. */
  startDate: ISODate | null;
  cells: CoverageCell[];
  checks: { passed: number; failed: number };
  /** Every problem, oldest first (not only those inside `months`). */
  issues: CoverageIssue[];
}

const monthOf = (d: ISODate): ISOMonth => d.slice(0, 7);
const ISSUE_RANK: Record<CellIssue, number> = { gap: 1, negative: 2, break: 3 };

/** Months from `from` to `to`, inclusive, oldest first. */
export function monthRange(from: ISOMonth, to: ISOMonth): ISOMonth[] {
  const out: ISOMonth[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** Days of `[from, to]` (inclusive) that fall in `month`. */
function overlapDays(month: ISOMonth, from: ISODate, to: ISODate): number {
  const a = from > monthStart(month) ? from : monthStart(month);
  const b = to < monthEnd(month) ? to : monthEnd(month);
  return b < a ? 0 : diffDays(b, a) + 1;
}

/** Each consecutive pair of exact balances, with what the posted transactions in between add up to. */
export function balanceChecks(anchors: ExactAnchor[], daily: DayAmount[]): BalanceCheck[] {
  const sorted = [...anchors].sort((a, b) => a.date.localeCompare(b.date));
  const days = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  const out: BalanceCheck[] = [];
  let i = 0;
  for (let k = 1; k < sorted.length; k++) {
    const from = sorted[k - 1];
    const to = sorted[k];
    if (from.date === to.date) continue;
    while (i < days.length && days[i].date <= from.date) i++;
    const moved: number[] = [];
    while (i < days.length && days[i].date <= to.date) moved.push(days[i++].cents);
    const movedCents = sumCents(moved);
    out.push({ from, to, movedCents, differenceCents: to.cents - (from.cents + movedCents) });
  }
  return out;
}

/** Consecutive days below zero, as runs with their lowest point. */
export function negativeRuns(rows: DayAmount[]): { from: ISODate; to: ISODate; lowestCents: number; lowestDate: ISODate }[] {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const runs: { from: ISODate; to: ISODate; lowestCents: number; lowestDate: ISODate }[] = [];
  for (const r of sorted) {
    const last = runs.at(-1);
    if (last && addDays(last.to, 1) === r.date) {
      last.to = r.date;
      if (r.cents < last.lowestCents) Object.assign(last, { lowestCents: r.cents, lowestDate: r.date });
    } else {
      runs.push({ from: r.date, to: r.date, lowestCents: r.cents, lowestDate: r.date });
    }
  }
  return runs;
}

export function computeCoverage(input: CoverageInput): CoverageResult {
  const { accountClass, today } = input;
  const derivable = DERIVABLE_CLASSES.has(accountClass);
  const startDate = input.firstTxDate ?? input.firstBalanceDate;
  const endDate = today;

  // Transactions per month and origin, over the account's whole history.
  const counts = new Map<ISOMonth, Record<TxOrigin, number>>();
  for (const c of input.monthCounts) {
    const row = counts.get(c.month) ?? noCounts();
    row[c.origin] += c.count;
    counts.set(c.month, row);
  }
  const txIn = (m: ISOMonth) => TX_ORIGINS.reduce((n, o) => n + (counts.get(m)?.[o] ?? 0), 0);
  const balanceMonths = new Set(input.balanceSources.filter((b) => balanceIsData(b.source, derivable, input.fed)).map((b) => b.month));

  const checks = derivable ? balanceChecks(input.exactAnchors, input.daily) : [];
  const passed = checks.filter((c) => c.differenceCents === 0);
  const failed = checks.filter((c) => c.differenceCents !== 0);
  // A check covers the days after its first balance up to and including its second.
  const span = (c: BalanceCheck): [ISODate, ISODate] => [addDays(c.from.date, 1), c.to.date];
  const verifiedIn = (m: ISOMonth, from: ISODate, to: ISODate) =>
    passed.reduce((n, c) => {
      const [a, b] = span(c);
      return n + overlapDays(m, a > from ? a : from, b < to ? b : to);
    }, 0);
  const checkableIn = (m: ISOMonth) => (startDate && startDate <= endDate ? overlapDays(m, startDate, endDate) : 0);
  const touches = (m: ISOMonth, from: ISODate, to: ISODate) => overlapDays(m, from, to) > 0;

  const issues: CoverageIssue[] = [];
  const cellIssue = new Map<ISOMonth, CellIssue>();
  const mark = (m: ISOMonth, issue: CellIssue) => {
    const cur = cellIssue.get(m);
    if (!cur || ISSUE_RANK[issue] > ISSUE_RANK[cur]) cellIssue.set(m, issue);
  };

  // Quiet months: strictly between the first and last transaction months, nothing at all in them,
  // and not proven quiet by a passing check.
  const quiet: ISOMonth[] = [];
  if (derivable && input.firstTxDate && input.lastTxDate) {
    for (const m of monthRange(addMonths(monthOf(input.firstTxDate), 1), addMonths(monthOf(input.lastTxDate), -1))) {
      if (txIn(m) > 0 || balanceMonths.has(m)) continue;
      const days = daysInMonth(m);
      if (verifiedIn(m, monthStart(m), monthEnd(m)) >= days) continue;
      quiet.push(m);
    }
  }

  const claimed = new Set<ISOMonth>();
  for (const c of failed) {
    const [a, b] = span(c);
    const inside = quiet.filter((m) => touches(m, a, b));
    inside.forEach((m) => claimed.add(m));
    issues.push({ kind: "break", check: c, quietMonths: inside });
    for (const m of monthRange(monthOf(a), monthOf(b))) mark(m, "break");
  }
  // Consecutive quiet months not explained by a failed check become one gap each.
  for (const m of quiet.filter((q) => !claimed.has(q))) {
    const last = issues.at(-1);
    if (last?.kind === "gap" && addMonths(last.toMonth, 1) === m) last.toMonth = m;
    else issues.push({ kind: "gap", fromMonth: m, toMonth: m });
    mark(m, "gap");
  }
  if (NEGATIVE_CHECK_CLASSES.has(accountClass)) {
    for (const run of negativeRuns(input.negativeDerived)) {
      issues.push({ kind: "negative", ...run });
      for (const m of monthRange(monthOf(run.from), monthOf(run.to))) mark(m, "negative");
    }
  }
  issues.sort((x, y) => issueStart(x).localeCompare(issueStart(y)));

  const startMonth = startDate ? monthOf(startDate) : null;
  const cells: CoverageCell[] = input.months.map((m) => {
    const row = counts.get(m) ?? noCounts();
    const total = txIn(m);
    const hasBalances = balanceMonths.has(m);
    let kind: CellKind;
    if (!startMonth || m < startMonth) kind = total > 0 ? mainOrigin(row) : "before";
    else if (total > 0) kind = mainOrigin(row);
    else kind = hasBalances ? "balances" : "empty";
    const checkableDays = checkableIn(m);
    const verifiedDays = startDate ? Math.min(checkableDays, verifiedIn(m, startDate, endDate)) : 0;
    return { month: m, kind, counts: row, hasBalances, checkableDays, verifiedDays, issue: cellIssue.get(m) ?? null };
  });

  return { startDate, cells, checks: { passed: passed.length, failed: failed.length }, issues };
}

/**
 * Whether a real balance says anything about its month. On cash and card accounts exact balances
 * speak through the checks instead (a statement's opening balance sits on the previous month's last
 * day), and the nightly cron only copies the balance of an account no feed updates.
 */
export function balanceIsData(source: string, derivable: boolean, fed: boolean): boolean {
  if (!derivable) return true;
  if (EXACT_SOURCES.has(source)) return false;
  return source !== "cron" || fed;
}

function mainOrigin(row: Record<TxOrigin, number>): TxOrigin {
  return TX_ORIGINS.reduce((best, o) => (row[o] > row[best] ? o : best), TX_ORIGINS[0]);
}

export function issueStart(i: CoverageIssue): string {
  return i.kind === "break" ? addDays(i.check.from.date, 1) : i.kind === "gap" ? monthStart(i.fromMonth) : i.from;
}

// ---------------------------------------------------------------------------------------------
// Statement rows
// ---------------------------------------------------------------------------------------------

/** Posted transactions summed per day, with the PDF statement import they came from (if any). */
export interface DayRow extends DayAmount {
  /** The import batch of a PDF statement; null for every other row. */
  statement: string | null;
}

/**
 * A card statement lists a purchase on the day it was made, but the purchase counts on the
 * statement it posted in: one made on the 25th that posts on the 27th is on the statement closing
 * next month. So for the balance checks the rows of a PDF statement count on that statement's
 * closing date, the way the statement itself adds them up: the closing date stored with the
 * import, else the first exact balance on or after its newest row, else (nothing to tie them to)
 * their own dates.
 */
export function statementDays(rows: DayRow[], closings: ReadonlyMap<string, ISODate | null>, anchors: ExactAnchor[]): DayAmount[] {
  const anchorDates = anchors.map((a) => a.date).sort();
  const newest = new Map<string, ISODate>();
  for (const r of rows) {
    if (!r.statement) continue;
    const cur = newest.get(r.statement);
    if (!cur || r.date > cur) newest.set(r.statement, r.date);
  }
  const closingOf = new Map<string, ISODate>();
  for (const [id, last] of newest) {
    const d = closings.get(id) ?? anchorDates.find((a) => a >= last) ?? null;
    if (d) closingOf.set(id, d);
  }
  const byDay = new Map<ISODate, number[]>();
  for (const r of rows) {
    const d = (r.statement && closingOf.get(r.statement)) || r.date;
    const list = byDay.get(d) ?? [];
    list.push(r.cents);
    byDay.set(d, list);
  }
  return [...byDay]
    .map(([date, list]) => ({ date, cents: sumCents(list) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------------------------
// Freshness
// ---------------------------------------------------------------------------------------------

/**
 * How a connection is doing, as far as data reaching the app goes:
 * - ok: synced within STALE_SYNC_HOURS;
 * - failing: its latest sync failed, but one succeeded within STALE_SYNC_HOURS (a network blip
 *   that the next scheduled sync usually clears): nothing to chase yet;
 * - paused: switched off on purpose;
 * - stale: no successful sync for STALE_SYNC_HOURS, or never;
 * - reauth: the provider wants the person to sign in again; nothing arrives until they do, or until a daily retry gets in.
 */
export type FeedHealth = "ok" | "failing" | "paused" | "stale" | "reauth";
const HEALTH_RANK: Record<FeedHealth, number> = { ok: 0, failing: 1, paused: 2, stale: 3, reauth: 4 };
/** Health that needs the person's attention. */
export const STALE_HEALTH: ReadonlySet<FeedHealth> = new Set<FeedHealth>(["stale", "reauth"]);

export interface FeedFact {
  connectionId: string;
  status: ConnectionStatus;
  lastSuccessAt: Date | string | null;
}

export function feedHealth(f: Omit<FeedFact, "connectionId">, now: Date): FeedHealth {
  if (f.status === "disabled") return "paused";
  if (f.status === "reauth_required") return "reauth";
  const t = f.lastSuccessAt ? new Date(f.lastSuccessAt).getTime() : null;
  if (t === null || now.getTime() - t > STALE_SYNC_HOURS * 3_600_000) return "stale";
  return f.status === "error" ? "failing" : "ok";
}

export type Freshness =
  /** Fed by a connection (its own, or the feeds merged into it): the healthiest one counts. */
  | { kind: "feed"; health: FeedHealth; lastSuccessAt: string | null; stale: boolean }
  /** Cash or card account kept up to date by importing statements or CSV files. */
  | { kind: "imported"; dataThrough: ISODate | null; stale: boolean }
  /** A balance kept by hand, by quotes or by home-value estimates: nothing to chase. */
  | { kind: "manual"; stale: false };

export function freshnessOf(input: {
  accountClass: AccountClass;
  feeds: Omit<FeedFact, "connectionId">[];
  /** Whether statements or CSV files were ever imported into it (else its balance is kept by hand). */
  imported: boolean;
  /** Newest transaction or exact balance. */
  dataThrough: ISODate | null;
  today: ISODate;
  now: Date;
}): Freshness {
  if (input.feeds.length) {
    // Data arrives through any healthy feed, so an account with one is up to date; a broken
    // connection is listed on its own (see connection health on the coverage page).
    const health = input.feeds.map((f) => feedHealth(f, input.now)).reduce((b, h) => (HEALTH_RANK[h] < HEALTH_RANK[b] ? h : b));
    const newest = input.feeds
      .map((f) => (f.lastSuccessAt ? new Date(f.lastSuccessAt).getTime() : null))
      .reduce<number | null>((m, t) => (t !== null && (m === null || t > m) ? t : m), null);
    return { kind: "feed", health, lastSuccessAt: newest === null ? null : new Date(newest).toISOString(), stale: STALE_HEALTH.has(health) };
  }
  if (input.imported && DERIVABLE_CLASSES.has(input.accountClass)) {
    const stale = !input.dataThrough || diffDays(input.today, input.dataThrough) > STALE_IMPORT_DAYS;
    return { kind: "imported", dataThrough: input.dataThrough, stale };
  }
  return { kind: "manual", stale: false };
}
