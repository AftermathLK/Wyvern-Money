// Cron-safe (no `server-only`): the low-balance alert job reads forecasts with a system AuthContext.
import { and, eq, gte, inArray, lte, not } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, diffDays, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { paystubs, recurringSeries, transactions, type AccountClass } from "@/lib/db/schema";
import {
  EVERYDAY_WINDOW_DAYS,
  everydayRate,
  forecastStatus,
  isRecurringTx,
  lowBalanceWarning,
  planCardPayments,
  projectBalance,
  scheduleFromLast,
  usualDepositsRate,
  type EverydayRate,
  type ForecastItem,
  type LowBalanceWarning,
  type Projection,
  type RecurringMatcher,
} from "@/lib/finance/forecast";
import { payForecast, STUB_MAX_AGE_DAYS, type PayChange, type PayForecast } from "@/lib/finance/paychecks";
import { detectRecurring, matchOccurrences, merchantKeysRelated, occurrencesBetween, seriesOccurrences, type HistoryTx } from "@/lib/finance/recurring";
import { applyBps, percentBps, sumCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { refundForecastDate } from "@/lib/finance/refunds";
import { accountDigitsOf, depositSplitOf, figuresOf } from "./paystub-rows";
import { getRefunds } from "./refunds";
import { CASH_CLASSES, HISTORY_MONTHS, loadHistory } from "./recurring";

export interface AccountForecast {
  id: string;
  name: string;
  accountClass: AccountClass;
  visibility: "personal" | "shared";
  currency: string;
  projection: Projection;
  /** The account's everyday-spending rate, whether or not it is in the projection. */
  everyday: EverydayRate | null;
  /** The account's usual-deposits rate, whether or not it is in the projection. */
  deposits: EverydayRate | null;
  /** The line this account is held to: the person's (household currency), or zero in an account of another currency. */
  alertCents: Cents;
  status: "ok" | "low" | "overdraft";
}

/** A paycheck on its way, worked out from the viewer's own paystubs (never shown to anyone else). */
export interface PaycheckAhead {
  employer: string;
  date: ISODate;
  late: boolean;
  netCents: Cents;
  /** stub = a saved paystub whose deposit hasn't shown up yet; planned = worked out from earlier ones. */
  basis: "stub" | "planned";
  reimbursement: boolean;
  /** The pay date of the stub a planned check is worked out from. */
  like: ISODate | null;
  change: { cents: Cents; why: PayChange } | null;
  /** Where it goes; `account` null when it isn't an account the viewer has here. */
  parts: { cents: Cents; account: string | null; last4: string | null }[];
}

export interface ForecastData {
  today: ISODate;
  horizonDays: number;
  everyday: boolean;
  deposits: boolean;
  /** Expected refunds counted (off unless asked for). */
  refunds: boolean;
  /** Open refunds into the accounts shown that could be counted (whether or not they are). */
  refundsAvailable: number;
  thresholdCents: Cents;
  accounts: AccountForecast[];
  /** The viewer's next paychecks, when their paystubs show regular pay into an account in this view. */
  pay: PaycheckAhead[];
}

interface TransferRow extends HistoryTx {
  partnerAccountId: string | null;
}

/** Accounts a forecast covers: checking, savings and cash that aren't archived or hidden. */
function forecastable(a: AccessibleAccount): boolean {
  return CASH_CLASSES.has(a.accountClass) && !a.isArchived && !a.isHidden;
}

async function loadTransfers(accountIds: string[], from: ISODate, to: ISODate): Promise<TransferRow[]> {
  if (!accountIds.length) return [];
  const partner = alias(transactions, "partner");
  return db
    .select({
      id: transactions.id,
      date: transactions.date,
      amountCents: transactions.amountCents,
      accountId: transactions.accountId,
      merchantKey: transactions.merchantKey,
      payee: transactions.payee,
      categoryId: transactions.categoryId,
      partnerAccountId: partner.accountId,
    })
    .from(transactions)
    .leftJoin(partner, eq(partner.id, transactions.transferPairId))
    .where(
      and(
        inArray(transactions.accountId, accountIds),
        eq(transactions.isTransfer, true),
        gte(transactions.date, from),
        lte(transactions.date, to),
        not(transactions.isExcluded),
      ),
    );
}

const nameOf = (a: AccessibleAccount) => a.customName || a.name;

/** Whether an amount in the household's currency (pay, a bill on no account) can be planned into this account: nothing is converted. */
const inHouseholdCurrency = (a: AccessibleAccount) => !a.foreign;

/**
 * The pay the caller's own paystubs point to. Only the caller's stubs are read, whoever else shares
 * the account it lands in: another member sees that account's pay as any other detected deposit.
 */
async function loadPay(auth: AuthContext, accounts: AccessibleAccount[], cashIds: Set<string>, history: HistoryTx[], today: ISODate, end: ISODate): Promise<PayForecast> {
  const rows = await db
    .select()
    .from(paystubs)
    .where(
      and(
        eq(paystubs.ownerUserId, auth.user.id),
        eq(paystubs.householdId, auth.user.householdId),
        gte(paystubs.payDate, addDays(today, -HISTORY_MONTHS * 31 - STUB_MAX_AGE_DAYS)),
      ),
    );
  return payForecast({
    stubs: rows.map((r) => ({ id: r.id, employer: r.employer, payDate: r.payDate as ISODate, figures: figuresOf(r), split: depositSplitOf(r) })),
    history,
    accounts: accounts.filter(inHouseholdCurrency).map((a) => ({ id: a.id, digits: accountDigitsOf(a), forecast: cashIds.has(a.id) })),
    today,
    end,
  });
}

/**
 * Day-by-day forecast of every checking, savings and cash account the caller can see in `scope`
 * (see `finance/forecast.ts` for what moves a balance). Everything is worked out over all the
 * caller's accounts, so an account's forecast doesn't change with the scope switcher; the scope only
 * picks which accounts are returned.
 *
 * Isolation: only the caller's accessible accounts and series are read. A card payment whose card the
 * caller can't see is planned from the paying account's own rows; the card's id only groups them and
 * nothing of it (name, balance, kind) reaches the result.
 */
export async function getForecast(
  auth: AuthContext,
  scope: Scope,
  today: ISODate,
  horizonDays: number,
  opts: { everyday?: boolean; deposits?: boolean; refunds?: boolean; thresholdCents?: Cents } = {},
): Promise<ForecastData> {
  const everydayOn = opts.everyday ?? true;
  const depositsOn = opts.deposits ?? true;
  const refundsOn = opts.refunds ?? false;
  const thresholdCents = opts.thresholdCents ?? 0;
  const end = addDays(today, horizonDays);
  const [all, inScope] = await Promise.all([
    listAccessibleAccounts(auth, "all"),
    scope === "all" ? null : listAccessibleAccounts(auth, scope),
  ]);
  const byId = new Map(all.map((a) => [a.id, a]));
  const cash = all.filter(forecastable);
  const cashIds = new Set(cash.map((a) => a.id));
  const shown = (inScope ?? all).filter((a) => cashIds.has(a.id));
  if (!shown.length) {
    return { today, horizonDays, everyday: everydayOn, deposits: depositsOn, refunds: refundsOn, refundsAvailable: 0, thresholdCents, accounts: [], pay: [] };
  }

  const historyFrom = addDays(today, -HISTORY_MONTHS * 31);
  const [rawHistory, rawTransfers, seriesRows] = await Promise.all([
    loadHistory(all.map((a) => a.id), historyFrom, today),
    loadTransfers([...cashIds], historyFrom, today),
    db.select().from(recurringSeries).where(eq(recurringSeries.householdId, auth.user.householdId)),
  ]);
  const txAccount = new Map(rawHistory.map((t) => [t.id, t.accountId]));

  // Pay planned from the caller's own paystubs takes the place of its past deposits: they aren't
  // detected again, averaged into usual deposits, or planned from a tracked series.
  const pay = await loadPay(auth, all, cashIds, rawHistory.filter((t) => inHouseholdCurrency(byId.get(t.accountId)!)), today, end);
  const history = rawHistory.filter((t) => !pay.payIds.has(t.id));
  const transfers = rawTransfers.filter((t) => !pay.payIds.has(t.id));

  // Series the caller can see (family, or their own personal ones, on an account they can see or none).
  const visible = seriesRows.filter(
    (r) => !r.dismissedAt && (r.scope === "family" || r.ownerUserId === auth.user.id) && (!r.accountId || byId.has(r.accountId)),
  );
  const trackedMatchers: RecurringMatcher[] = visible.map((r) => ({
    accountId: r.accountId,
    merchantKey: r.merchantKey,
    payee: r.payee,
    amountCents: r.amountCents,
    amountToleranceBps: r.amountToleranceBps,
  }));
  const items: ForecastItem[] = [...pay.items];

  // Busiest checking (most outflows in the last 90 days) for a series with no account, by ownership:
  // a family series lands on a shared account, a personal one on an account the caller owns, in the household's currency.
  const windowStart = addDays(today, -EVERYDAY_WINDOW_DAYS);
  const outflows = new Map<string, number>();
  for (const t of history) if (t.amountCents < 0 && !t.isTransfer && t.date > windowStart) outflows.set(t.accountId, (outflows.get(t.accountId) ?? 0) + 1);
  const busiest = (family: boolean) =>
    cash
      .filter((a) => a.accountClass === "checking" && inHouseholdCurrency(a) && (family ? a.visibility === "shared" : a.accessLevel === "owner"))
      .sort((a, b) => (outflows.get(b.id) ?? 0) - (outflows.get(a.id) ?? 0))[0]?.id ?? null;

  // Tracked series: every unpaid occurrence up to the horizon (one up to a week overdue counts today).
  const used = new Set<string>();
  for (const r of visible.filter((s) => s.isActive && !pay.isPaySeries(s))) {
    let accountId = r.accountId;
    let assumed = false;
    if (!accountId) {
      const lookback = occurrencesBetween(r.frequency, r.anchorDate, addDays(today, -120), today);
      const paid = matchOccurrences(r, lookback, history, today, new Set()).filter((o) => o.paidTransactionId).at(-1);
      accountId = paid ? (txAccount.get(paid.paidTransactionId!) ?? null) : busiest(r.scope === "family");
      assumed = true;
    }
    // On a card (or a brokerage, a loan): it reaches cash through the card payment, if at all.
    if (!accountId || !cashIds.has(accountId)) continue;
    for (const o of matchOccurrences(r, seriesOccurrences(r, addDays(today, -7), end), history, today, used)) {
      if (o.status === "paid") continue;
      items.push({
        accountId,
        date: o.date < today ? today : o.date,
        amountCents: r.amountCents,
        label: r.name,
        kind: r.amountCents < 0 ? "bill" : "income",
        source: "tracked",
        late: o.date < today,
        seriesId: r.id,
        ...(assumed ? { assumedAccount: true } : {}),
      });
    }
  }

  // Repeating payments and deposits nobody tracks or dismissed. Another member's personal series
  // doesn't hide a pattern on a shared account: the caller can't see it, and the money still moves.
  const suppressed = (p: { accountId: string; merchantKey: string; payee: string; amountCents: Cents }) =>
    seriesRows.some(
      (r) =>
        (r.dismissedAt ? r.accountId === p.accountId : visible.includes(r) && (!r.accountId || r.accountId === p.accountId)) &&
        Math.sign(r.amountCents) === Math.sign(p.amountCents) &&
        merchantKeysRelated(r.merchantKey, p.merchantKey),
    ) || isRecurringTx({ id: "", date: today, categoryId: null, ...p }, trackedMatchers);
  const patterns = detectRecurring(
    history.filter((t) => cashIds.has(t.accountId)),
    today,
  ).filter((p) => !suppressed(p));
  for (const p of patterns) {
    for (const d of scheduleFromLast(p, today, end)) {
      items.push({ accountId: p.accountId, ...d, amountCents: p.amountCents, label: p.payee, kind: p.amountCents < 0 ? "bill" : "income", source: "detected" });
    }
  }

  // Transfers a tracked series doesn't already cover.
  const loose = transfers.filter((t) => !isRecurringTx(t, trackedMatchers));
  const isCard = (id: string | null) => !!id && byId.get(id)?.accountClass === "credit_card";

  // Card payments, per paying account and card. A card paid from several places: each pays its share
  // of the balance owed, by what the card received from it over 90 days.
  const cardGroups = new Map<string, TransferRow[]>();
  for (const t of loose) {
    if (t.amountCents >= 0 || !isCard(t.partnerAccountId)) continue;
    const key = `${t.accountId}|${t.partnerAccountId}`;
    cardGroups.set(key, [...(cardGroups.get(key) ?? []), t]);
  }
  const received = new Map<string, Cents[]>();
  for (const t of history) if (t.isTransfer && t.amountCents > 0 && t.date > windowStart && isCard(t.accountId)) received.set(t.accountId, [...(received.get(t.accountId) ?? []), t.amountCents]);
  for (const [key, rows] of cardGroups) {
    const [payerId, cardId] = key.split("|");
    const card = byId.get(cardId)!;
    // Owed in another currency than it is paid from: planned from the payments themselves.
    const owed = card.currency === byId.get(payerId)!.currency ? Math.max(0, -card.currentBalanceCents) : null;
    const mine = -sumCents(rows.filter((r) => r.date > windowStart).map((r) => r.amountCents));
    const total = sumCents(received.get(cardId) ?? []);
    const share = total > 0 ? Math.min(10_000, percentBps(mine, total)) : 10_000;
    for (const p of planCardPayments({ payments: rows, owedCents: owed === null ? null : applyBps(owed, share), today, end })) {
      items.push({ accountId: payerId, date: p.date, amountCents: p.amountCents, label: `Payment to ${nameOf(card)}`, kind: "card", source: "history", late: p.late, basis: p.basis });
    }
  }

  // Other repeating transfers (savings, a loan, a brokerage): detected patterns, both ways.
  const others = loose.filter((t) => !(t.amountCents < 0 && isCard(t.partnerAccountId)));
  const transferPatterns = detectRecurring(
    others.map((t) => ({ ...t, isTransfer: false })),
    today,
  );
  for (const p of transferPatterns) {
    for (const d of scheduleFromLast(p, today, end)) {
      items.push({ accountId: p.accountId, ...d, amountCents: p.amountCents, label: p.payee, kind: "transfer", source: "detected" });
    }
  }
  // Money that keeps leaving for somewhere outside the forecast (a card or account the caller can't
  // see, a loan, a brokerage) without a fixed pattern: planned like a card payment from its average.
  // A destination one of the patterns above already covers is left to it. Between two forecast
  // accounts only a real pattern counts, or one side would move alone.
  const outGroups = new Map<string, TransferRow[]>();
  for (const t of others) {
    if (t.amountCents >= 0 || !t.partnerAccountId || cashIds.has(t.partnerAccountId)) continue;
    const key = `${t.accountId}|${t.partnerAccountId}`;
    outGroups.set(key, [...(outGroups.get(key) ?? []), t]);
  }
  for (const [key, rows] of outGroups) {
    const payerId = key.split("|")[0];
    const covered = transferPatterns.some(
      (p) => p.accountId === payerId && p.amountCents < 0 && rows.some((r) => merchantKeysRelated(p.merchantKey, r.merchantKey)),
    );
    if (covered) continue;
    const latest = [...rows].sort((a, b) => a.date.localeCompare(b.date)).at(-1)!;
    const partner = byId.get(latest.partnerAccountId!);
    const label = partner ? `Transfer to ${nameOf(partner)}` : latest.payee;
    for (const p of planCardPayments({ payments: rows, owedCents: null, today, end })) {
      items.push({ accountId: payerId, date: p.date, amountCents: p.amountCents, label, kind: "transfer", source: "history", late: p.late });
    }
  }

  // Expected refunds back into a forecast account, only when asked for. One whose deposit is already here, even only
  // suggested, never counts: the deposit is in the balance (or about to be confirmed), so it would count twice.
  const shownIds = new Set(shown.map((a) => a.id));
  let refundsAvailable = 0;
  for (const r of (await getRefunds(auth, "all", today)).open) {
    if (!cashIds.has(r.charge.accountId)) continue;
    const date = refundForecastDate({ expectedBy: r.expectedBy, hasDeposit: r.suggestions.length > 0 }, today, end);
    if (!date) continue;
    if (shownIds.has(r.charge.accountId)) refundsAvailable++;
    if (!refundsOn) continue;
    items.push({ accountId: r.charge.accountId, date, amountCents: r.amountCents, label: `Refund from ${r.charge.payee}`, kind: "refund", source: "refund", late: r.late });
  }

  // Everyday spending and usual deposits: what's left once tracked series and detected patterns are taken out.
  const recurring: RecurringMatcher[] = [...trackedMatchers, ...patterns];
  const firstDate = new Map<string, ISODate>();
  for (const t of rawHistory) if (!firstDate.has(t.accountId) || t.date < firstDate.get(t.accountId)!) firstDate.set(t.accountId, t.date);

  const alertLine = (a: AccessibleAccount) => (inHouseholdCurrency(a) ? thresholdCents : 0);
  const accounts: AccountForecast[] = shown.map((a) => {
    const own = history.filter((t) => t.accountId === a.id);
    const rate = everydayRate(own, recurring, firstDate.get(a.id) ?? null, today);
    const deposits = usualDepositsRate(own, recurring, firstDate.get(a.id) ?? null, today);
    const projection = projectBalance({
      startCents: a.currentBalanceCents,
      items: items.filter((i) => i.accountId === a.id),
      everyday: everydayOn ? rate : null,
      deposits: depositsOn ? deposits : null,
      today,
      horizonDays,
    });
    return {
      id: a.id,
      name: nameOf(a),
      accountClass: a.accountClass,
      visibility: a.visibility,
      currency: a.currency,
      projection,
      everyday: rate,
      deposits,
      alertCents: alertLine(a),
      status: forecastStatus(projection, alertLine(a)),
    };
  });
  const paychecks: PaycheckAhead[] = pay.ahead
    .filter((c) => c.parts.some((p) => p.accountId && shownIds.has(p.accountId)))
    .map((c) => ({
      ...c,
      parts: c.parts.map((p) => {
        const account = p.accountId ? byId.get(p.accountId) : undefined;
        return { cents: p.cents, account: account ? nameOf(account) : null, last4: p.last4 };
      }),
    }));
  return { today, horizonDays, everyday: everydayOn, deposits: depositsOn, refunds: refundsOn, refundsAvailable, thresholdCents, accounts, pay: paychecks };
}

export interface LowBalanceAhead {
  accountId: string;
  name: string;
  currency: string;
  warning: LowBalanceWarning;
}

/**
 * Accounts projected to cross below `thresholdCents` (or below zero) within `days`, with everyday
 * spending counted and usual deposits left out (money that comes at no set time may come late, so a
 * warning errs early): what the low-balance alert and Overview's note report. Their links open the
 * forecast with deposits off (`LOW_BALANCE_VIEW` in finance/forecast), so the page shows the same dip.
 */
export async function getLowBalanceAhead(
  auth: AuthContext,
  scope: Scope,
  today: ISODate,
  thresholdCents: Cents,
  days: number,
): Promise<LowBalanceAhead[]> {
  const data = await getForecast(auth, scope, today, Math.max(1, days), { everyday: true, deposits: false, thresholdCents });
  const out: LowBalanceAhead[] = [];
  for (const a of data.accounts) {
    const warning = lowBalanceWarning(a.projection, a.alertCents, days);
    if (warning) out.push({ accountId: a.id, name: a.name, currency: a.currency, warning });
  }
  return out.sort((x, y) => diffDays(x.warning.date, y.warning.date) || x.name.localeCompare(y.name));
}
