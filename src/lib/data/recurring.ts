// Cron-safe (no `server-only`): background notification jobs reuse these reads with a system AuthContext.
import { and, eq, gte, inArray, isNotNull, isNull, lte, not, or, type SQL } from "drizzle-orm";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, monthEnd, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { recurringSeries, transactions, type AccountClass, type RecurringFrequency } from "@/lib/db/schema";
import {
  detectRecurring,
  matchOccurrences,
  merchantKeysRelated,
  monthlyEquivalent,
  nextOccurrence,
  seriesOccurrences,
  seriesStart,
  type DetectedPattern,
  type HistoryTx,
  type Occurrence,
} from "@/lib/finance/recurring";
import { cashFlowAccounts } from "@/lib/finance/cash-flow";
import { sumCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { getCategoryCatalog, labelsFor, type CategoryOption } from "./transactions";

export const CASH_CLASSES: ReadonlySet<AccountClass> = new Set(["checking", "savings", "cash"]);
export const HISTORY_MONTHS = 13;
const FORECAST_DAYS = 30;

export interface SeriesView {
  id: string;
  name: string;
  payee: string | null;
  merchantKey: string | null;
  accountId: string | null;
  accountName: string | null;
  /** Its account's currency when that isn't the household's: shown in it, in no total. */
  otherCurrency: string | null;
  categoryId: string | null;
  amountCents: Cents;
  amountToleranceBps: number;
  frequency: RecurringFrequency;
  anchorDate: ISODate;
  nextDueDate: ISODate;
  monthlyCents: Cents;
  scope: "family" | "personal";
  isMine: boolean;
  isActive: boolean;
  isAutoDetected: boolean;
  isSubscription: boolean;
  notes: string | null;
  editable: boolean;
  lastPaidDate: ISODate | null;
}

export interface SuggestionView extends DetectedPattern {
  accountName: string;
  scope: "family" | "personal";
}

export interface CalendarEntry extends Occurrence {
  name: string;
  amountCents: Cents;
  otherCurrency: string | null;
}

export interface ForecastEntry {
  date: ISODate;
  seriesId: string;
  name: string;
  amountCents: Cents;
  accountName: string | null;
  otherCurrency: string | null;
  overdue: boolean;
}

export interface RecurringPageData {
  scope: Scope;
  month: ISOMonth;
  today: ISODate;
  series: SeriesView[];
  suggestions: SuggestionView[];
  calendar: CalendarEntry[];
  forecast: { entries: ForecastEntry[]; totalOutflow: Cents; totalInflow: Cents; cashOnHand: Cents; cashAccounts: number };
  summary: { monthlyBills: Cents; monthlyIncome: Cents; subscriptionCount: number; subscriptionMonthly: Cents; activeCount: number };
  accounts: { id: string; name: string; visibility: "personal" | "shared"; editable: boolean }[];
  categoryOptions: CategoryOption[];
  categoryLabels: Record<string, string>;
}

/** Series the caller may see in a scope (account access is re-checked by the caller). */
export function seriesScopeFilter(auth: AuthContext, scope: Scope): SQL {
  const mine = eq(recurringSeries.ownerUserId, auth.user.id);
  const family = eq(recurringSeries.scope, "family");
  const base = and(eq(recurringSeries.householdId, auth.user.householdId), isNull(recurringSeries.dismissedAt))!;
  if (scope === "family") return and(base, family)!;
  if (scope === "personal") return and(base, eq(recurringSeries.scope, "personal"), mine)!;
  return and(base, or(family, mine))!;
}

/** A series is visible when it has no account or its account is in the caller's scope. */
function accountVisible(accountId: string | null, accounts: Map<string, AccessibleAccount>) {
  return !accountId || accounts.has(accountId);
}

export function canEditSeries(
  auth: AuthContext,
  s: { scope: "family" | "personal"; ownerUserId: string | null; accountId: string | null },
  account: AccessibleAccount | undefined,
): boolean {
  if (s.scope === "personal" && s.ownerUserId !== auth.user.id) return false;
  if (!s.accountId) return true;
  return !!account && (account.accessLevel === "owner" || account.accessLevel === "editor");
}

export async function loadHistory(accountIds: string[], from: ISODate, to: ISODate): Promise<HistoryTx[]> {
  if (!accountIds.length) return [];
  return db
    .select({
      id: transactions.id,
      date: transactions.date,
      amountCents: transactions.amountCents,
      accountId: transactions.accountId,
      merchantKey: transactions.merchantKey,
      payee: transactions.payee,
      categoryId: transactions.categoryId,
      isTransfer: transactions.isTransfer,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.accountId, accountIds),
        gte(transactions.date, from),
        lte(transactions.date, to),
        not(transactions.isExcluded),
      ),
    );
}

/**
 * Detected patterns for accounts the caller can see (not yet tracked or dismissed). Income only
 * where pay lands (checking, savings, cash): a card's unlinked payments or a brokerage's dividends
 * aren't income to plan around.
 */
export async function detectSuggestions(
  auth: AuthContext,
  accounts: AccessibleAccount[],
  today: ISODate,
  history?: HistoryTx[],
  historyDays = HISTORY_MONTHS * 31,
) {
  const hist = history ?? (await loadHistory(accounts.map((a) => a.id), addDays(today, -historyDays), today));
  const cash = new Set(accounts.filter((a) => CASH_CLASSES.has(a.accountClass)).map((a) => a.id));
  // Nothing is suggested from an account left out of cash flow (a 401(k)'s monthly buys aren't a bill).
  const flow = new Set(cashFlowAccounts(accounts).map((a) => a.id));
  // What the caller tracks or can see tracked, and what anyone dismissed on that very account. Another member's personal item
  // hides nothing (as in the forecast): the caller doesn't see it, and a gap here would tell of it. A series suppresses only
  // its own direction, so a tracked bill doesn't hide that merchant's paycheck.
  const existing = await db
    .select({ accountId: recurringSeries.accountId, merchantKey: recurringSeries.merchantKey, amountCents: recurringSeries.amountCents, dismissedAt: recurringSeries.dismissedAt })
    .from(recurringSeries)
    .where(
      and(
        eq(recurringSeries.householdId, auth.user.householdId),
        isNotNull(recurringSeries.merchantKey),
        or(eq(recurringSeries.scope, "family"), eq(recurringSeries.ownerUserId, auth.user.id), and(isNotNull(recurringSeries.dismissedAt), isNotNull(recurringSeries.accountId))),
      ),
    );
  return detectRecurring(hist, today).filter(
    (p) =>
      flow.has(p.accountId) &&
      (p.amountCents < 0 || cash.has(p.accountId)) &&
      !existing.some(
        (e) =>
          (!e.accountId || e.accountId === p.accountId) &&
          Math.sign(e.amountCents) === Math.sign(p.amountCents) &&
          merchantKeysRelated(e.merchantKey, p.merchantKey),
      ),
  );
}

export async function getRecurringPageData(
  auth: AuthContext,
  scope: Scope,
  month: ISOMonth,
  today: ISODate,
  opts: { suggestions?: boolean; forecastDays?: number } = {},
): Promise<RecurringPageData> {
  const accounts = await listAccessibleAccounts(auth, scope);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const ids = accounts.map((a) => a.id);
  const historyFrom = [addDays(today, -HISTORY_MONTHS * 31), monthStart(month)].sort()[0];
  const forecastTo = addDays(today, Math.max(FORECAST_DAYS, opts.forecastDays ?? 0));
  const historyTo = [forecastTo, monthEnd(month)].sort().reverse()[0];

  const [rows, history, catalog] = await Promise.all([
    db.select().from(recurringSeries).where(seriesScopeFilter(auth, scope)),
    loadHistory(ids, historyFrom, historyTo),
    getCategoryCatalog(auth),
  ]);
  const visible = rows.filter((r) => accountVisible(r.accountId, byId));
  const outflowHistory = history.filter((h) => h.amountCents !== 0);

  // Most recent payment per series (for "last paid" and to roll the anchor forward).
  const used = new Set<string>();
  const series: SeriesView[] = visible.map((r) => {
    const acct = r.accountId ? byId.get(r.accountId) : undefined;
    const lookbackFrom = addDays(today, -120);
    const recent = matchOccurrences(
      { ...r, amountToleranceBps: r.amountToleranceBps },
      seriesOccurrences(r, lookbackFrom, today),
      outflowHistory,
      today,
      new Set(),
    );
    const lastPaid = recent.filter((o) => o.paidDate).at(-1)?.paidDate ?? r.lastSeenDate ?? null;
    // Next due: the first occurrence from today that isn't already paid (early payments count).
    const upcoming = seriesOccurrences(r, addDays(today, -3), addDays(today, 400)).slice(0, 4);
    const status = matchOccurrences(r, upcoming, outflowHistory, today, used);
    const start = seriesStart(r);
    const nextDue =
      status.find((o) => o.status !== "paid")?.date ?? nextOccurrence(r.frequency, r.anchorDate, start && start > today ? start : today);
    return {
      id: r.id,
      name: r.name,
      payee: r.payee,
      merchantKey: r.merchantKey,
      accountId: r.accountId,
      accountName: acct ? acct.customName || acct.name : null,
      otherCurrency: acct?.foreign ? acct.currency : null,
      categoryId: r.categoryId,
      amountCents: r.amountCents,
      amountToleranceBps: r.amountToleranceBps,
      frequency: r.frequency,
      anchorDate: r.anchorDate,
      nextDueDate: nextDue,
      monthlyCents: monthlyEquivalent(r.frequency, r.amountCents),
      scope: r.scope,
      isMine: r.scope === "personal" && r.ownerUserId === auth.user.id,
      isActive: r.isActive,
      isAutoDetected: r.isAutoDetected,
      isSubscription: r.isSubscription,
      notes: r.notes,
      editable: canEditSeries(auth, r, acct),
      lastPaidDate: lastPaid,
    };
  });
  series.sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.nextDueDate.localeCompare(b.nextDueDate) || a.name.localeCompare(b.name));
  const active = series.filter((s) => s.isActive);
  const rowById = new Map(visible.map((r) => [r.id, r]));

  // Calendar for the selected month.
  const calUsed = new Set<string>();
  const calendar: CalendarEntry[] = [];
  for (const s of active) {
    const r = rowById.get(s.id)!;
    const dates = seriesOccurrences(r, monthStart(month), monthEnd(month));
    for (const o of matchOccurrences(r, dates, outflowHistory, today, calUsed)) calendar.push({ ...o, name: s.name, amountCents: s.amountCents, otherCurrency: s.otherCurrency });
  }
  calendar.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

  // 30-day forecast from today (plus anything overdue in the last week that's still unpaid).
  const fcUsed = new Set<string>();
  const entries: ForecastEntry[] = [];
  for (const s of active) {
    const r = rowById.get(s.id)!;
    const dates = seriesOccurrences(r, addDays(today, -7), forecastTo);
    for (const o of matchOccurrences(r, dates, outflowHistory, today, fcUsed)) {
      if (o.status === "paid") continue;
      entries.push({
        date: o.date < today ? today : o.date,
        seriesId: s.id,
        name: s.name,
        amountCents: s.amountCents,
        accountName: s.accountName,
        otherCurrency: s.otherCurrency,
        overdue: o.status === "overdue",
      });
    }
  }
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.amountCents - b.amountCents);
  const cash = accounts.filter((a) => CASH_CLASSES.has(a.accountClass) && !a.isArchived && !a.foreign);

  const suggestions =
    opts.suggestions === false
      ? []
      : scopeFilterSuggestions(await detectSuggestions(auth, accounts, today, history.filter((h) => h.date <= today)), byId);

  // Added up: what is in the household's currency.
  const home = active.filter((s) => !s.otherCurrency);
  const homeEntries = entries.filter((e) => !e.otherCurrency);
  const bills = home.filter((s) => s.amountCents < 0);
  const subs = bills.filter((s) => s.isSubscription);
  return {
    scope,
    month,
    today,
    series,
    suggestions,
    calendar,
    forecast: {
      entries,
      totalOutflow: sumCents(homeEntries.filter((e) => e.amountCents < 0).map((e) => e.amountCents)),
      totalInflow: sumCents(homeEntries.filter((e) => e.amountCents > 0).map((e) => e.amountCents)),
      cashOnHand: sumCents(cash.map((a) => a.currentBalanceCents)),
      cashAccounts: cash.length,
    },
    summary: {
      monthlyBills: sumCents(bills.map((s) => s.monthlyCents)),
      monthlyIncome: sumCents(home.filter((s) => s.amountCents > 0).map((s) => s.monthlyCents)),
      subscriptionCount: subs.length,
      subscriptionMonthly: sumCents(subs.map((s) => s.monthlyCents)),
      activeCount: active.length,
    },
    accounts: accounts
      .filter((a) => !a.isArchived)
      .map((a) => ({
        id: a.id,
        name: a.customName || a.name,
        visibility: a.visibility,
        editable: a.accessLevel === "owner" || a.accessLevel === "editor",
      })),
    categoryOptions: catalog.categoryOptions,
    categoryLabels: labelsFor(catalog, [...series, ...suggestions].map((s) => s.categoryId)),
  };
}

function scopeFilterSuggestions(patterns: DetectedPattern[], byId: Map<string, AccessibleAccount>): SuggestionView[] {
  return patterns
    .filter((p) => byId.has(p.accountId))
    .map((p) => {
      const a = byId.get(p.accountId)!;
      return { ...p, accountName: a.customName || a.name, scope: a.visibility === "shared" ? "family" : "personal" };
    });
}

/** Upcoming unpaid bills for the Overview widget. */
export async function getUpcomingBills(auth: AuthContext, scope: Scope, today: ISODate, days = 14) {
  const data = await getRecurringPageData(auth, scope, today.slice(0, 7), today, { suggestions: false, forecastDays: days });
  const until = addDays(today, days);
  return {
    entries: data.forecast.entries.filter((e) => e.date <= until && e.amountCents < 0),
    totalOutflow: sumCents(data.forecast.entries.filter((e) => e.date <= until && e.amountCents < 0 && !e.otherCurrency).map((e) => e.amountCents)),
    categoryLabels: data.categoryLabels,
    monthlyBills: data.summary.monthlyBills,
  };
}

