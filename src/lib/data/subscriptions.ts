// Cron-safe (no `server-only`): the daily notification routine audits each person's subscriptions.
import { and, eq, ilike, or } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { addDays, epochSecondsToISO, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { categories, recurringSeries } from "@/lib/db/schema";
import type { PricedCharge } from "@/lib/finance/price-levels";
import {
  QUIET_DAYS,
  auditSubscriptions,
  auditTotals,
  chargesNear,
  pickChargeGroup,
  type AccountContext,
  type AuditTotals,
  type SubscriptionAudit,
  type SubscriptionInput,
} from "@/lib/finance/subscriptions";
import type { Scope } from "@/lib/scope";
import { canEditSeries, detectSuggestions, loadHistory, seriesScopeFilter } from "./recurring";

export interface SubscriptionRow extends SubscriptionAudit {
  accountName: string | null;
  /** Its account's currency when that isn't the household's: shown in it, in no total. */
  otherCurrency: string | null;
  /** Tracked: the series' scope; found: its account's (shared → family). */
  scope: "family" | "personal";
  tracked: boolean;
  /** Tracked: the viewer may change the series. Found: always (tracking needs only sight of the account). */
  editable: boolean;
  /** The payee its charges carry, for "Show charges". */
  payee: string;
  /** The subscription a `duplicate` flag points at. */
  duplicateOf: { name: string; accountName: string | null } | null;
}

export interface SubscriptionAuditData {
  scope: Scope;
  today: ISODate;
  /** The first day of the history read. */
  historyFrom: ISODate;
  rows: SubscriptionRow[];
  totals: AuditTotals;
}

/**
 * Days of history the audit reads: about two years, so a yearly subscription has charged twice
 * (detection needs two charges) by the time its next renewal is a month away.
 */
export const AUDIT_HISTORY_DAYS = 760;

interface ChargeGroup {
  accountId: string;
  merchantKey: string;
  payee: string;
  charges: PricedCharge[];
}

/** The viewer's categories (family or their own) whose name says subscription. */
async function subscriptionCategoryIds(auth: AuthContext): Promise<Set<string>> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        eq(categories.householdId, auth.user.householdId),
        or(eq(categories.scope, "family"), eq(categories.ownerUserId, auth.user.id)),
        ilike(categories.name, "%subscri%"),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

const dayOf = (d: Date, timeZone: string) => epochSecondsToISO(Math.floor(d.getTime() / 1000), timeZone);

/**
 * The subscription audit over the accounts the viewer can see in a scope (not archived).
 * Subscriptions are tracked series marked as one, plus detected patterns nobody tracks or dismissed
 * that look like one: a fixed amount going out, a known service's name or a category called
 * "Subscriptions". Their charges are the account's charges from that merchant within half to double
 * the price, over the last two years (AUDIT_HISTORY_DAYS).
 */
export async function getSubscriptionAudit(auth: AuthContext, scope: Scope, today: ISODate, timeZone = "UTC"): Promise<SubscriptionAuditData> {
  const accounts = await listAccessibleAccounts(auth, scope);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const nameOf = (id: string | null) => {
    const a = id ? byId.get(id) : undefined;
    return a ? a.customName || a.name : null;
  };
  const otherCurrency = (id: string | null) => {
    const a = id ? byId.get(id) : undefined;
    return a?.foreign ? a.currency : null;
  };
  const historyFrom = addDays(today, -AUDIT_HISTORY_DAYS);
  const [history, seriesRows, subCats] = await Promise.all([
    loadHistory(
      accounts.map((a) => a.id),
      historyFrom,
      today,
    ),
    db.select().from(recurringSeries).where(seriesScopeFilter(auth, scope)),
    subscriptionCategoryIds(auth),
  ]);

  // Outflows by account and merchant, one charge per day (a day's charges summed), date order.
  const groups = new Map<string, ChargeGroup>();
  for (const t of [...history].sort((a, b) => a.date.localeCompare(b.date))) {
    if (t.amountCents >= 0 || t.isTransfer || !t.merchantKey) continue;
    const k = `${t.accountId}|${t.merchantKey}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { accountId: t.accountId, merchantKey: t.merchantKey, payee: t.payee, charges: [] }));
    const last = g.charges.at(-1);
    if (last?.date === t.date) last.amountCents += t.amountCents;
    else g.charges.push({ date: t.date, amountCents: t.amountCents });
    g.payee = t.payee;
  }
  const groupList = [...groups.values()];

  const inputs: SubscriptionInput[] = [];
  const meta = new Map<string, Omit<SubscriptionRow, keyof SubscriptionAudit | "duplicateOf">>();
  const used = new Set<string>();

  for (const r of seriesRows) {
    if (!r.isSubscription || r.amountCents >= 0) continue;
    if (r.accountId && !byId.has(r.accountId)) continue;
    const g = pickChargeGroup(r, groupList);
    if (g) used.add(`${g.accountId}|${g.merchantKey}`);
    const accountId = r.accountId ?? g?.accountId ?? null;
    inputs.push({
      key: r.id,
      seriesId: r.id,
      name: r.name,
      accountId,
      merchantKey: r.merchantKey ?? g?.merchantKey ?? null,
      frequency: r.frequency,
      trackedCents: r.amountCents,
      referenceCents: r.amountCents,
      active: r.isActive,
      pausedOn: r.isActive ? null : dayOf(r.updatedAt, timeZone),
      reviewedOn: r.reviewedAt ? dayOf(r.reviewedAt, timeZone) : null,
      charges: g ? chargesNear(g.charges, r.amountCents) : [],
    });
    meta.set(r.id, {
      accountName: nameOf(accountId),
      otherCurrency: otherCurrency(accountId),
      scope: r.scope,
      tracked: true,
      editable: canEditSeries(auth, r, r.accountId ? byId.get(r.accountId) : undefined),
      payee: g?.payee ?? r.payee ?? r.name,
    });
  }

  for (const p of await detectSuggestions(auth, accounts, today, history)) {
    if (p.amountCents >= 0 || p.variableAmount) continue;
    if (!p.isSubscription && !(p.categoryId && subCats.has(p.categoryId))) continue;
    const k = `${p.accountId}|${p.merchantKey}`;
    if (used.has(k)) continue;
    used.add(k);
    const g = groups.get(k);
    inputs.push({
      key: k,
      seriesId: null,
      name: p.payee,
      accountId: p.accountId,
      merchantKey: p.merchantKey,
      frequency: p.frequency,
      trackedCents: null,
      referenceCents: p.amountCents,
      active: true,
      pausedOn: null,
      reviewedOn: null,
      charges: g ? chargesNear(g.charges, p.amountCents) : [],
    });
    meta.set(k, {
      accountName: nameOf(p.accountId),
      otherCurrency: otherCurrency(p.accountId),
      scope: byId.get(p.accountId)?.visibility === "shared" ? "family" : "personal",
      tracked: false,
      editable: true,
      payee: g?.payee ?? p.payee,
    });
  }

  // What else each account carried lately: anything going out that isn't a transfer or a subscription.
  const quietFrom = addDays(today, -QUIET_DAYS);
  const context = new Map<string, AccountContext>();
  for (const t of history) {
    let c = context.get(t.accountId);
    if (!c) context.set(t.accountId, (c = { otherOutflows: 0, earliest: null }));
    if (!c.earliest || t.date < c.earliest) c.earliest = t.date;
    if (t.amountCents < 0 && !t.isTransfer && t.date > quietFrom && !used.has(`${t.accountId}|${t.merchantKey}`)) c.otherOutflows++;
  }

  const audits = auditSubscriptions(inputs, context, today);
  const byKey = new Map(audits.map((a) => [a.key, a]));
  const rows: SubscriptionRow[] = audits.map((a) => {
    const twinKey = a.flags.find((f) => f.kind === "duplicate")?.otherKey;
    const twin = twinKey ? byKey.get(twinKey) : undefined;
    return {
      ...a,
      ...meta.get(a.key)!,
      duplicateOf: twin ? { name: twin.name, accountName: meta.get(twin.key)?.accountName ?? null } : null,
    };
  });
  return { scope, today, historyFrom, rows, totals: auditTotals(audits.filter((a) => !meta.get(a.key)!.otherCurrency), today) };
}
