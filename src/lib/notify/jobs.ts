import { and, asc, eq, gt, gte, inArray, isNull, lte, notLike, sql } from "drizzle-orm";
import { systemAuthFor, type SessionUser } from "@/lib/auth/access";
import { addDays, dayLabel, diffDays, monthEnd, todayISO, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { accounts, households, notifications, systemSettings, transactions, users } from "@/lib/db/schema";
import type { TransactionStatus } from "@/lib/db/schema/enums";
import { getBudgetMonth, type BudgetRow } from "@/lib/data/budget";
import { listAccessibleAccounts } from "@/lib/auth/access";
import { getLowBalanceAhead } from "@/lib/data/forecast";
import { LOW_BALANCE_VIEW } from "@/lib/finance/forecast";
import { getUpcomingBills } from "@/lib/data/recurring";
import { getPriceAlerts } from "@/lib/data/collections";
import { getRefunds } from "@/lib/data/refunds";
import { alertCrossing } from "@/lib/finance/collectible-prices";
import { getSubscriptionAudit } from "@/lib/data/subscriptions";
import { flowsByCategory, getCategoryIndex, netWorthSeries } from "@/lib/data/reports";
import { classifyFlows } from "@/lib/finance/budget";
import { detectFee, FEE_KIND_NOUN, isHomeLoan, type FeeMatch } from "@/lib/finance/fees";
import { MANUAL_ID_PREFIX } from "@/lib/finance/manual-entries";
import { formatCents, formatBps, type Cents } from "@/lib/money";
import { BUDGET_THRESHOLDS_BPS } from "./catalog";
import { announce } from "./announced";
import { duePeriod, lastDigestChance, type DigestPeriod } from "./digest-period";
import { accountAudiences, flushHeldPushes, loadPrefs, localClock, notify, prefsTimezone } from "./engine";
import { jobOutcome, runSteps, stepsLeft, type RoutineRun, type Step } from "./steps";
import { loggableError } from "@/lib/log-error";

/**
 * Alert producers run by the scheduler (and right after a sync): large transactions, budget
 * 80%/100%, upcoming bills and net-worth / cash-flow digests. Every read for a person goes through
 * the same DAL-filtered data functions as the UI, with a `system` AuthContext for that person.
 */

const WATERMARK_KEY = "notify_tx_watermark";
/** Only alert on transactions dated within this many days (initial syncs backfill months). */
const RECENT_DAYS = 7;

async function getSetting<T>(key: string): Promise<T | null> {
  const row = await db.query.systemSettings.findFirst({ where: eq(systemSettings.key, key) });
  return (row?.value as T | undefined) ?? null;
}

async function setSetting(key: string, value: unknown) {
  await db
    .insert(systemSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedAt: new Date() } });
}

async function activeMembers(householdId?: string): Promise<SessionUser[]> {
  const rows = await db
    .select({
      id: users.id,
      householdId: users.householdId,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      avatarColor: users.avatarColor,
      totpEnabled: users.totpEnabled,
    })
    .from(users)
    .where(householdId ? and(eq(users.isActive, true), eq(users.householdId, householdId)) : eq(users.isActive, true));
  return rows;
}

async function householdMeta() {
  const rows = await db.select({ id: households.id, timezone: households.timezone, currency: households.baseCurrency }).from(households);
  return new Map(rows.map((r) => [r.id, r]));
}

const money = (cents: Cents, currency: string) => formatCents(Math.abs(cents), { currency });

// -------------------------------------------------------------------------------------------------
// Large transactions
// -------------------------------------------------------------------------------------------------

/**
 * New rows since the last scan (a pending charge that posts counts as new) → owner/shared audience → each recipient's own
 * threshold. The same amount posting is not announced twice; a second charge of it is (`unannounced`).
 */
export async function scanNewTransactions(): Promise<{ scanned: number; alerts: number; households: string[] }> {
  const scanStart = new Date();
  const stored = await getSetting<{ at: string }>(WATERMARK_KEY);
  // First run: start from "now − 1h" so an existing database is not replayed.
  const since = stored?.at ? new Date(new Date(stored.at).getTime() - 2 * 60 * 1000) : new Date(scanStart.getTime() - 60 * 60 * 1000);
  const minDate = addDays(todayISO("UTC"), -RECENT_DAYS - 1);

  const rows = await db
    .select({
      id: transactions.id,
      householdId: transactions.householdId,
      accountId: transactions.accountId,
      amountCents: transactions.amountCents,
      payee: transactions.payee,
      date: transactions.date,
      status: transactions.status,
      currency: transactions.currency,
      accountName: sql<string>`coalesce(${accounts.customName}, ${accounts.name})`,
      rawDescription: transactions.rawDescription,
      providerCategory: transactions.providerCategory,
      tags: transactions.tags,
      accountClass: accounts.accountClass,
      subtype: accounts.subtype,
      metadata: accounts.metadata,
      name: accounts.name,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        gt(transactions.createdAt, since),
        lte(transactions.createdAt, scanStart),
        gte(transactions.date, minDate),
        eq(transactions.isTransfer, false),
        eq(transactions.isExcluded, false),
        isNull(transactions.importBatchId),
        // Entered by hand: the person who typed it already knows.
        notLike(transactions.externalId, `${MANUAL_ID_PREFIX}%`),
        eq(accounts.isArchived, false),
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.createdAt), asc(transactions.id));

  let alerts = 0;
  if (rows.length) {
    const audiences = await accountAudiences(rows.map((r) => r.accountId));
    const allUsers = [...new Set([...audiences.values()].flat())];
    const prefs = await loadPrefs(allUsers);
    const minThreshold = Math.min(...[...prefs.values()].map((p) => p.largeTransactionThresholdCents), Number.MAX_SAFE_INTEGER);
    const recentCutoff = new Date(scanStart.getTime() - 10 * 24 * 60 * 60 * 1000);

    for (const t of rows) {
      const audience = audiences.get(t.accountId) ?? [];
      if (!audience.length) continue;
      const fee = detectFee({
        description: t.rawDescription,
        payee: t.payee,
        amountCents: t.amountCents,
        accountClass: t.accountClass,
        homeLoan: isHomeLoan(t),
        providerCategory: t.providerCategory,
        tags: t.tags ?? [],
      });
      if (fee && !fee.reversal && !fee.homeLoan) alerts += await feeAlert(t, fee, audience, recentCutoff);
      if (Math.abs(t.amountCents) < minThreshold) continue;
      const { tell, same } = await unannounced("large_transaction", t, audience, recentCutoff);
      const outflow = t.amountCents < 0;
      const res = await notify({
        householdId: t.householdId,
        userIds: tell,
        type: "large_transaction",
        severity: outflow ? "warning" : "info",
        title: `${outflow ? "Large charge" : "Large deposit"}: ${money(t.amountCents, t.currency)} ${outflow ? "at" : "from"} ${t.payee}`,
        body: `${t.accountName} · ${t.date}${t.status === "pending" ? " · pending" : ""}${same}`,
        url: `/transactions?q=${encodeURIComponent(t.payee.slice(0, 60))}`,
        data: { transactionId: t.id, accountId: t.accountId, amountCents: String(t.amountCents) },
        // With the amount: a pending charge keeps its row when it posts, and one that posted for more is news.
        dedupeKey: `large-tx:${t.id}:${t.amountCents}`,
        gate: "notifyLargeTransactions",
        filter: (p) => Math.abs(t.amountCents) >= p.largeTransactionThresholdCents,
      });
      alerts += res.created;
    }
  }
  await setSetting(WATERMARK_KEY, { at: scanStart.toISOString() });
  return { scanned: rows.length, alerts, households: [...new Set(rows.map((r) => r.householdId))] };
}

/**
 * Who hasn't heard of this charge yet, among the notices of the last 10 days about its account and amount (`announce` has the
 * rule). A notice whose pending charge posted under a new id follows it there. `same` = what to add to the notice's text when it
 * is another charge of an amount already announced.
 */
async function unannounced(
  type: "large_transaction" | "fee",
  t: { id: string; accountId: string; amountCents: Cents; status: TransactionStatus; date: ISODate },
  audience: string[],
  recentCutoff: Date,
): Promise<{ tell: string[]; same: string }> {
  const seen = await db
    .select({ id: notifications.id, userId: notifications.userId, transactionId: sql<string | null>`${notifications.data}->>'transactionId'` })
    .from(notifications)
    .where(
      and(
        inArray(notifications.userId, audience),
        eq(notifications.type, type),
        gt(notifications.createdAt, recentCutoff),
        sql`${notifications.data}->>'accountId' = ${t.accountId}`,
        sql`${notifications.data}->>'amountCents' = ${String(t.amountCents)}`,
      ),
    )
    .orderBy(asc(notifications.createdAt), asc(notifications.id));
  if (!seen.length) return { tell: audience, same: "" };
  const about = [...new Set(seen.map((n) => n.transactionId).filter((id): id is string => id !== null))];
  const rows = await db
    .select({ id: transactions.id, status: transactions.status, date: transactions.date })
    .from(transactions)
    .where(and(eq(transactions.accountId, t.accountId), inArray(sql`${transactions.id}::text`, about)));
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const { tell, follow, sameAs } = announce(t, audience, seen.map((n) => ({ ...n, row: rowOf.get(n.transactionId ?? "") ?? null })));
  if (follow.length) {
    await db
      .update(notifications)
      .set({ data: sql`jsonb_set(${notifications.data}, '{transactionId}', to_jsonb(${t.id}::text))` })
      .where(inArray(notifications.id, follow));
  }
  const same = !sameAs ? "" : sameAs === t.date ? " · the same amount as another that day" : ` · the same amount as on ${dayLabel(sameAs)}`;
  return { tell, same };
}

/**
 * A fee or interest charge that just posted, to everyone who sees its account. A pending fee that posts under a new
 * id isn't announced again; a second fee of the same amount is.
 */
async function feeAlert(
  t: { id: string; householdId: string; accountId: string; amountCents: Cents; payee: string; date: ISODate; status: TransactionStatus; currency: string; accountName: string },
  fee: FeeMatch,
  audience: string[],
  recentCutoff: Date,
): Promise<number> {
  const { tell, same } = await unannounced("fee", t, audience, recentCutoff);
  const noun = FEE_KIND_NOUN[fee.kind];
  const res = await notify({
    householdId: t.householdId,
    userIds: tell,
    type: "fee",
    severity: "warning",
    title: `${noun[0].toUpperCase()}${noun.slice(1)}: ${money(t.amountCents, t.currency)} on ${t.accountName}`,
    body: `${t.payee} · ${t.date}${t.status === "pending" ? " · pending" : ""}${same}`,
    url: "/reports/fees",
    data: { transactionId: t.id, accountId: t.accountId, amountCents: String(t.amountCents), kind: fee.kind },
    dedupeKey: `fee:${t.id}:${t.amountCents}`,
    gate: "notifyFees",
  });
  return res.created;
}

// -------------------------------------------------------------------------------------------------
// Budget 80% / 100%
// -------------------------------------------------------------------------------------------------

function thresholdReached(row: BudgetRow): { bps: number; usedBps: number; allowance: Cents } | null {
  if (row.kind !== "variable" && row.kind !== "fixed") return null;
  const allowance = row.available + row.used;
  if (allowance <= 0 || row.used <= 0) return null;
  const usedBps = Math.floor((row.used * 10000) / allowance);
  // Bills land in one payment: only "over plan" is news for fixed categories.
  if (row.kind === "fixed") return row.used > allowance ? { bps: 10000, usedBps, allowance } : null;
  const hit = [...BUDGET_THRESHOLDS_BPS].reverse().find((t) => usedBps >= t);
  return hit ? { bps: hit, usedBps, allowance } : null;
}

/**
 * Family categories are judged on the Family budget (shared accounts) and go to every member;
 * personal categories on their owner's Personal budget and go to the owner only.
 */
export async function checkBudgets(householdId: string): Promise<number> {
  const members = await activeMembers(householdId);
  if (!members.length) return 0;
  const meta = (await householdMeta()).get(householdId);
  const tz = meta?.timezone ?? "UTC";
  const currency = meta?.currency ?? "USD";
  const today = todayISO(tz);
  const month = today.slice(0, 7);
  const daysLeft = diffDays(monthEnd(month), today);
  let created = 0;

  const alert = async (row: BudgetRow, recipients: string[], scopeKey: string) => {
    const hit = thresholdReached(row);
    if (!hit) return;
    const over = hit.bps >= 10000;
    const tail = `${daysLeft} day${daysLeft === 1 ? "" : "s"} left this month`;
    const res = await notify({
      householdId,
      userIds: recipients,
      type: over ? "budget_exceeded" : "budget_warning",
      severity: over ? "critical" : "warning",
      title: over
        ? row.used > hit.allowance
          ? `${row.name} is over budget`
          : `${row.name} budget fully used`
        : `${row.name}: ${formatBps(hit.usedBps, { digits: 0 })} of budget used`,
      body: over
        ? `${money(row.used, currency)} of ${money(hit.allowance, currency)}${row.used > hit.allowance ? ` (${money(row.used - hit.allowance, currency)} over)` : ""} · ${tail}`
        : `${money(row.used, currency)} of ${money(hit.allowance, currency)} · ${tail}`,
      url: "/budget",
      data: { categoryId: row.categoryId, month, usedBps: hit.usedBps },
      dedupeKey: `budget:${scopeKey}:${row.categoryId}:${month}:${hit.bps}`,
      gate: "notifyBudget",
    });
    created += res.created;
  };

  const rep = members.find((m) => m.role === "owner") ?? members[0];
  const family = await getBudgetMonth(systemAuthFor(rep), "family", month, today);
  for (const g of family.groups) for (const row of g.rows) if (row.scope === "family") await alert(row, members.map((m) => m.id), "family");

  for (const m of members) {
    const personal = await getBudgetMonth(systemAuthFor(m), "personal", month, today);
    for (const g of personal.groups) for (const row of g.rows) if (row.scope === "personal") await alert(row, [m.id], m.id);
  }
  return created;
}

// -------------------------------------------------------------------------------------------------
// Daily per-user routine: bill reminders + digests at the user's digest hour
// -------------------------------------------------------------------------------------------------

function whenLabel(date: ISODate, today: ISODate): string {
  const d = diffDays(date, today);
  if (d <= 0) return "today";
  if (d === 1) return "tomorrow";
  // From six days on a weekday alone could be this week's.
  return `on ${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC", ...(d >= 6 ? { month: "short", day: "numeric" } : {}) })}`;
}

async function billReminders(user: SessionUser, today: ISODate, days: number, currency: string): Promise<number> {
  const auth = systemAuthFor(user);
  const bills = await getUpcomingBills(auth, "all", today, days);
  let created = 0;
  for (const e of bills.entries) {
    if (e.overdue || e.date < today) continue;
    const res = await notify({
      householdId: user.householdId,
      userIds: [user.id],
      type: "bill_upcoming",
      severity: e.date === today ? "warning" : "info",
      title: `${e.name} due ${whenLabel(e.date, today)}`,
      body: `${money(e.amountCents, e.otherCurrency ?? currency)}${e.accountName ? ` · ${e.accountName}` : ""}`,
      url: "/recurring",
      data: { seriesId: e.seriesId, dueDate: e.date },
      dedupeKey: `bill:${e.seriesId}:${e.date}`,
      gate: "notifyBills",
    });
    created += res.created;
  }
  return created;
}

/** Days a low-balance warning for one account stays quiet after it was sent. */
const LOW_BALANCE_COOLDOWN_DAYS = 7;

/**
 * Low balance ahead: the person's own forecast (every account they can see, everyday spending
 * counted) crossing below their threshold, or into an overdraft, within their lookahead. Only a
 * crossing warns (an account already below the line doesn't repeat it daily), once per account per
 * projected date, and at most once a week per account.
 */
async function lowBalanceAlerts(user: SessionUser, today: ISODate, thresholdCents: Cents, days: number): Promise<number> {
  const auth = systemAuthFor(user);
  const ahead = await getLowBalanceAhead(auth, "all", today, thresholdCents, days);
  if (!ahead.length) return 0;
  const recent = await db
    .select({ accountId: sql<string | null>`${notifications.data} ->> 'accountId'` })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, user.id),
        eq(notifications.type, "low_balance"),
        gte(notifications.createdAt, new Date(Date.now() - LOW_BALANCE_COOLDOWN_DAYS * 86_400_000)),
      ),
    );
  const quiet = new Set(recent.map((r) => r.accountId));
  let created = 0;
  for (const a of ahead) {
    if (quiet.has(a.accountId)) continue;
    const w = a.warning;
    const when = w.date === today ? "today" : `by ${dayLabel(w.date)}`;
    const title = w.balanceCents < 0 ? `${a.name} may be overdrawn ${when}` : `${a.name} may drop below ${formatCents(thresholdCents, { currency: a.currency, hideCents: thresholdCents % 100 === 0 })} ${when}`;
    const res = await notify({
      householdId: user.householdId,
      userIds: [user.id],
      type: "low_balance",
      severity: w.overdraft ? "critical" : "warning",
      title,
      body: `Forecast: ${formatCents(w.balanceCents, { currency: a.currency })} on ${dayLabel(w.date)}${w.lowDate !== w.date ? `, lowest ${formatCents(w.lowCents, { currency: a.currency })} on ${dayLabel(w.lowDate)}` : ""}.`,
      url: `/recurring/forecast?account=${a.accountId}&${LOW_BALANCE_VIEW}`,
      data: { accountId: a.accountId, date: w.date, balanceCents: w.balanceCents },
      dedupeKey: `lowbal:${a.accountId}:${w.date}`,
      gate: "notifyLowBalance",
    });
    created += res.created;
  }
  return created;
}

async function sendDigest(user: SessionUser, period: DigestPeriod, freq: string, today: ISODate, currency: string): Promise<number> {
  const auth = systemAuthFor(user);
  const accs = await listAccessibleAccounts(auth, "all");
  if (!accs.length) return 0;
  const [series, flows, index, bills] = await Promise.all([
    netWorthSeries(accs, today),
    flowsByCategory(accs.map((a) => a.id), period.from, period.to),
    getCategoryIndex(auth),
    getUpcomingBills(auth, "all", today, 7),
  ]);
  const current = series.at(-1)?.netWorth ?? 0;
  const baseDate = addDays(period.from, -1);
  let base: number | null = null;
  for (const p of series) {
    if (p.date <= baseDate) base = p.netWorth;
    else break;
  }
  const kindOf = (id: string | null) => (id ? (index.get(id)?.groupKind ?? null) : null);
  const totals = classifyFlows(flows.map((f) => ({ kind: kindOf(f.categoryId), inflow: f.inflow, outflow: f.outflow })));
  const top = flows
    .filter((f) => {
      const k = kindOf(f.categoryId);
      return f.categoryId && (k === "fixed" || k === "variable") && f.net < 0;
    })
    .sort((a, b) => a.net - b.net)
    .slice(0, 3)
    .map((f) => `${index.get(f.categoryId!)?.label ?? "Other"} ${money(f.net, currency)}`);

  const delta = base === null ? null : current - base;
  const deltaText =
    delta === null ? "" : ` (${delta >= 0 ? "+" : "−"}${money(delta, currency)}${base ? `, ${formatBps(Math.round((delta * 10000) / Math.abs(base)), { signDisplay: "exceptZero", digits: 1 })}` : ""})`;
  const net = totals.incomeCents - totals.expenseCents;
  const parts = [
    `${period.label}: in ${money(totals.incomeCents, currency)} · out ${money(totals.expenseCents, currency)} · net ${net >= 0 ? "+" : "−"}${money(net, currency)}.`,
    top.length ? `Top spending: ${top.join(", ")}.` : "",
    bills.entries.length ? `${bills.entries.length} bill${bills.entries.length === 1 ? "" : "s"} due in the next 7 days (${money(bills.totalOutflow, currency)}).` : "",
  ].filter(Boolean);

  const title = `${freq[0].toUpperCase()}${freq.slice(1)} digest · net worth ${formatCents(current, { currency, hideCents: true })}${deltaText}`;
  const res = await notify({
    householdId: user.householdId,
    userIds: [user.id],
    type: "digest",
    severity: "info",
    title,
    body: parts.join(" "),
    url: "/overview",
    data: { period: period.key, netWorthCents: current, deltaCents: delta, incomeCents: totals.incomeCents, expenseCents: totals.expenseCents },
    dedupeKey: `digest:${period.key}`,
  });
  return res.created;
}

/** A rise is announced while its first charge at the new price is this recent. */
const PRICE_RISE_NOTICE_DAYS = 14;
/** Yearly and half-yearly subscriptions are announced this many days before they renew. */
const RENEWAL_NOTICE_DAYS = 7;

/**
 * Subscriptions, from the person's own audit (every account they can see): a running one whose
 * latest charge went up (once per new price), and a yearly or half-yearly one renewing within a week
 * (once per renewal), so it can be cancelled first.
 */
async function subscriptionAlerts(user: SessionUser, today: ISODate, timeZone: string, currency: string): Promise<number> {
  const audit = await getSubscriptionAudit(systemAuthFor(user), "all", today, timeZone);
  let created = 0;
  for (const s of audit.rows) {
    if (s.state !== "active") continue;
    const cur = s.otherCurrency ?? currency;
    const where = s.accountName ? ` · ${s.accountName}` : "";
    const id = `${s.accountId ?? "any"}:${s.merchantKey ?? s.key}`;
    const c = s.change;
    if (c && c.toCents > c.fromCents && c.date >= addDays(today, -PRICE_RISE_NOTICE_DAYS)) {
      const res = await notify({
        householdId: user.householdId,
        userIds: [user.id],
        type: "subscription",
        severity: "info",
        title: `${s.name} went up to ${money(c.toCents, cur)}`,
        body: `From ${money(c.fromCents, cur)}, charged ${dayLabel(c.date)}: ${money(c.yearlyDeltaCents, cur)} more a year${where}.`,
        url: "/recurring/subscriptions",
        data: { key: s.key, date: c.date, fromCents: c.fromCents, toCents: c.toCents },
        dedupeKey: `subprice:${id}:${c.date}`,
        gate: "notifySubscriptions",
      });
      created += res.created;
    }
    if ((s.frequency === "annual" || s.frequency === "semiannual") && s.nextCharge) {
      const days = diffDays(s.nextCharge, today);
      if (days < 0 || days > RENEWAL_NOTICE_DAYS) continue;
      const res = await notify({
        householdId: user.householdId,
        userIds: [user.id],
        type: "subscription",
        severity: "info",
        title: `${s.name} renews ${whenLabel(s.nextCharge, today)}`,
        body: `${money(s.priceCents, cur)} ${s.frequency === "annual" ? "a year" : "every 6 months"}, expected ${dayLabel(s.nextCharge)}${where}. Cancel before then if you no longer use it.`,
        url: "/recurring/subscriptions",
        data: { key: s.key, date: s.nextCharge },
        dedupeKey: `renew:${id}:${s.nextCharge}`,
        gate: "notifySubscriptions",
      });
      created += res.created;
    }
  }
  return created;
}

/**
 * The person's own expected refunds: one that may have come back (a deposit is suggested), once per deposit, and one
 * that is late with nothing suggested, once per due day (moving the date arms it again).
 */
async function refundAlerts(user: SessionUser, today: ISODate, currency: string): Promise<number> {
  const { open } = await getRefunds(systemAuthFor(user), "all", today);
  let created = 0;
  for (const r of open.filter((x) => x.mine && x.editable)) {
    const amount = money(r.amountCents, r.charge.currency || currency);
    const best = r.suggestions[0];
    const res = best
      ? await notify({
          householdId: user.householdId,
          userIds: [user.id],
          type: "refund",
          severity: "success",
          title: `A refund may be back: ${money(best.amountCents, r.charge.currency || currency)} from ${best.payee}`,
          body: `${dayLabel(best.date)} on ${r.charge.accountName}, for ${amount} expected from ${r.charge.payee}. Confirm it on Refunds.`,
          url: "/transactions/refunds",
          data: { refundId: r.id, transactionId: best.transactionId },
          dedupeKey: `refund-back:${r.id}:${best.transactionId}`,
          gate: "notifyRefunds",
        })
      : r.late
        ? await notify({
            householdId: user.householdId,
            userIds: [user.id],
            type: "refund",
            severity: "warning",
            title: `Refund late: ${amount} from ${r.charge.payee}`,
            body: `Expected by ${dayLabel(r.expectedBy)} on ${r.charge.accountName}, and nothing like it has come back yet.`,
            url: "/transactions/refunds",
            data: { refundId: r.id, expectedBy: r.expectedBy },
            dedupeKey: `refund-late:${r.id}:${r.expectedBy}`,
            gate: "notifyRefunds",
          })
        : { created: 0 };
    created += res.created;
  }
  return created;
}

/**
 * The person's own price alerts on collection items: one notice per crossing (the newest stored price of one is on the
 * alert's side and the one before it wasn't), whichever day the routine first sees it.
 */
async function collectibleAlerts(user: SessionUser): Promise<number> {
  let created = 0;
  for (const a of await getPriceAlerts(systemAuthFor(user))) {
    const side = alertCrossing(a.alert, a.older, a.newer);
    if (!side || !a.newer || !a.older) continue;
    const line = side === "above" ? a.alert.above! : a.alert.below!;
    const res = await notify({
      householdId: user.householdId,
      userIds: [user.id],
      type: "collectible",
      severity: side === "above" ? "success" : "warning",
      title: `${a.name}: ${money(a.newer.cents, "USD")} for one, ${side === "above" ? "at or above" : "at or below"} your ${money(line, "USD")}`,
      body: `The market price (${a.label}) was ${money(a.older.cents, "USD")} on ${dayLabel(a.older.day)} and ${money(a.newer.cents, "USD")} on ${dayLabel(a.newer.day)}. In ${a.collection}.`,
      url: `/investments/collections?c=${a.accountId}`,
      data: { itemId: a.itemId, side, day: a.newer.day },
      dedupeKey: `collectible:${a.itemId}:${side}:${a.newer.day}`,
      gate: "notifyCollectibles",
    });
    created += res.created;
  }
  return created;
}

/**
 * Once per local day per user, at (or after) their digest hour: bill reminders for the next
 * `billReminderDays`, low-balance warnings, subscriptions, refunds, collection prices, then the digest when one is due
 * (daily / Mondays / the 1st, or the first day the server is back after it). Each runs whatever the others do; one that fails is tried again every hour that day.
 */
export async function runDailyRoutines(opts: { only?: string[] } = {}) {
  const out = { users: 0, bills: 0, lowBalance: 0, subscriptions: 0, refunds: 0, collectibles: 0, digests: 0, failed: [] as string[] };
  const members = (await activeMembers()).filter((m) => !opts.only || opts.only.includes(m.id));
  const meta = await householdMeta();
  const prefs = await loadPrefs(members.map((m) => m.id));
  const done = (await getSetting<Record<string, RoutineRun>>("notify_daily_runs")) ?? {};

  for (const m of members) {
    const p = prefs.get(m.id)!;
    const h = meta.get(m.householdId);
    const clock = localClock(prefsTimezone(p, h?.timezone ?? "UTC"));
    if (clock.hour < p.digestHour || done[m.id] === clock.date) continue;
    out.users++;
    const currency = h?.currency ?? "USD";
    const period = p.digestFrequency === "off" ? null : duePeriod(p.digestFrequency, clock.date, lastDigestChance(done[m.id]));
    const steps: (Step & { on: boolean })[] = [
      {
        name: "bill reminders",
        on: p.notifyBills,
        run: async () => (out.bills += await billReminders(m, clock.date, Math.min(Math.max(p.billReminderDays, 0), 14), currency)),
      },
      {
        name: "low-balance warnings",
        on: p.notifyLowBalance,
        run: async () =>
          (out.lowBalance += await lowBalanceAlerts(m, clock.date, Math.max(0, p.lowBalanceThresholdCents), Math.min(Math.max(p.lowBalanceDays, 3), 60))),
      },
      {
        name: "subscription notices",
        on: p.notifySubscriptions,
        run: async () => (out.subscriptions += await subscriptionAlerts(m, clock.date, prefsTimezone(p, h?.timezone ?? "UTC"), currency)),
      },
      { name: "refund notices", on: p.notifyRefunds, run: async () => (out.refunds += await refundAlerts(m, clock.date, currency)) },
      { name: "collection price alerts", on: p.notifyCollectibles, run: async () => (out.collectibles += await collectibleAlerts(m)) },
      {
        name: "digest",
        on: period !== null,
        run: async () => (out.digests += await sendDigest(m, period!, p.digestFrequency, clock.date, currency)),
      },
    ];
    const failed = await runSteps(stepsLeft(done[m.id], clock.date, steps).filter((s) => s.on), (name, err) =>
      console.error(`[notify] ${name} failed for user ${m.id}`, loggableError(err)),
    );
    done[m.id] = failed.length ? { date: clock.date, left: failed } : clock.date;
    out.failed.push(...failed);
  }
  await setSetting("notify_daily_runs", done);
  return out;
}

/** Send a digest right now for one user (Settings → "Send digest now"), whatever the schedule. */
export async function sendDigestNow(user: SessionUser): Promise<number> {
  const [p] = [...(await loadPrefs([user.id])).values()];
  const h = (await householdMeta()).get(user.householdId);
  const clock = localClock(prefsTimezone(p, h?.timezone ?? "UTC"));
  const freq = p.digestFrequency === "off" ? "weekly" : p.digestFrequency;
  const period: DigestPeriod =
    freq === "daily"
      ? { key: `manual:${Date.now()}`, label: "Yesterday", from: addDays(clock.date, -1), to: addDays(clock.date, -1) }
      : freq === "weekly"
        ? { key: `manual:${Date.now()}`, label: "Last 7 days", from: addDays(clock.date, -7), to: addDays(clock.date, -1) }
        : { key: `manual:${Date.now()}`, label: "Last 30 days", from: addDays(clock.date, -30), to: addDays(clock.date, -1) };
  return sendDigest(user, period, freq, clock.date, h?.currency ?? "USD");
}

// -------------------------------------------------------------------------------------------------
// Job entry points (scheduler)
// -------------------------------------------------------------------------------------------------

declare global {
  var __dmNotifyRunning: Promise<unknown> | undefined;
}

/** Fire-and-forget after a sync added rows; skipped while a scan is already running (the cron catches up). */
export function afterSyncAlerts(householdId: string) {
  if (globalThis.__dmNotifyRunning) return;
  globalThis.__dmNotifyRunning = (async () => {
    const scan = await scanNewTransactions();
    if (!scan.households.includes(householdId)) scan.households.push(householdId);
    for (const h of scan.households) await checkBudgets(h);
  })()
    .catch((err) => console.error("[notify] post-sync alerts failed", loggableError(err)))
    .finally(() => {
      globalThis.__dmNotifyRunning = undefined;
    });
}

const logStep = (name: string, err: unknown) => console.error(`[notify] ${name} failed`, loggableError(err));

/** Every few minutes: new-transaction alerts, budget thresholds where money moved, held pushes. Each runs whatever the others do. */
export async function runNotificationsJob(): Promise<string> {
  let scan: Awaited<ReturnType<typeof scanNewTransactions>> = { scanned: 0, alerts: 0, households: [] };
  let budget = 0;
  let pushed = 0;
  const failed = await runSteps([{ name: "new-transaction alerts", run: async () => (scan = await scanNewTransactions()) }], logStep);
  failed.push(
    ...(await runSteps(
      [
        ...scan.households.map((h) => ({ name: "budget alerts", run: async () => (budget += await checkBudgets(h)) })),
        { name: "held pushes", run: async () => (pushed = (await flushHeldPushes()).pushed) },
      ],
      logStep,
    )),
  );
  return jobOutcome(`${scan.scanned} new txn(s), ${scan.alerts} large-txn alert(s), ${budget} budget alert(s), ${pushed} held push(es) sent`, failed);
}

/** Hourly: budget sweep for every household + per-user daily routines, which run whatever the sweep does. */
export async function runDigestJob(): Promise<string> {
  const hh = await db.select({ id: households.id }).from(households);
  let budget = 0;
  const failed = await runSteps(
    hh.map((h) => ({ name: "budget alerts", run: async () => (budget += await checkBudgets(h.id)) })),
    logStep,
  );
  const daily = await runDailyRoutines();
  failed.push(...daily.failed);
  const summary = `${budget} budget alert(s), ${daily.users} user routine(s), ${daily.bills} bill reminder(s), ${daily.lowBalance} low-balance warning(s), ${daily.subscriptions} subscription notice(s), ${daily.refunds} refund notice(s), ${daily.collectibles} collection price alert(s), ${daily.digests} digest(s)`;
  return jobOutcome(summary, failed);
}
