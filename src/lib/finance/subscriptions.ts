/**
 * Subscription audit (pure; plain module, browser + server): today's price and what a year of it
 * costs, price changes, and the signs that one may be forgotten. Charges keep their sign (negative);
 * prices and costs here are positive (what it costs). Dates are ISO strings.
 */
import type { RecurringFrequency } from "@/lib/db/schema";
import { addDays, diffDays, type ISODate } from "@/lib/dates";
import { divideCents, sumCents, type Cents } from "@/lib/money";
import { priceLevels, samePrice, type PricedCharge } from "./price-levels";
import { merchantKeysRelated, monthlyAnchor, nextOccurrence, stillRunning } from "./recurring";

/** Charges a year at each frequency: a year at today's price is price × this, exactly. */
export const PER_YEAR: Record<RecurringFrequency, number> = {
  weekly: 52,
  biweekly: 26,
  semimonthly: 24,
  monthly: 12,
  quarterly: 4,
  semiannual: 2,
  annual: 1,
};

/** An account with nothing else charged to it for this long carries a subscription nobody watches. */
export const QUIET_DAYS = 90;
/** A subscription whose first charge is this recent started lately (a free trial that turned paid?). */
export const NEW_DAYS = 120;
/** A yearly, half-yearly or quarterly charge this close is worth a look before it renews. */
export const RENEWAL_DAYS = 30;
/** Price rises are shown for a year after they happen. */
export const RISE_DAYS = 365;
/** "Keep it" quiets the forgotten-looking signs for a year. */
export const REVIEW_DAYS = 365;
/** A renewal is quiet when it was kept within this many days before the renewal date. */
const RENEWAL_REVIEW_DAYS = 60;

export function yearlyCost(frequency: RecurringFrequency, priceCents: Cents): Cents {
  return priceCents * PER_YEAR[frequency];
}

export type AuditFlagKind = "price_up" | "only_charge" | "duplicate" | "new" | "renews_soon" | "charged_after_pause";

export interface AuditFlag {
  kind: AuditFlagKind;
  /** When the sign arose: a "Keep it" on or after this day quiets it. */
  since: ISODate;
  /** `duplicate`: the other subscription's key. */
  otherKey?: string;
}

export interface SubscriptionInput {
  /** Stable id: the series id when tracked, else `accountId|merchantKey`. */
  key: string;
  seriesId: string | null;
  name: string;
  /** The account its charges come from (a tracked series' own account, else where they were found). */
  accountId: string | null;
  merchantKey: string | null;
  frequency: RecurringFrequency;
  /** A tracked series' amount (negative); null when only detected. */
  trackedCents: Cents | null;
  /** The amount to fall back on when the charges don't read as a steady price (negative). */
  referenceCents: Cents;
  /** False for a paused series. */
  active: boolean;
  /** Last change to a paused series: it was paused on or before this day. */
  pausedOn: ISODate | null;
  reviewedOn: ISODate | null;
  /** Its charges, date order, one per day, negative. */
  charges: PricedCharge[];
}

export interface AccountContext {
  /** Outflows in the last QUIET_DAYS days that are neither transfers nor any subscription's charges. */
  otherOutflows: number;
  /** The account's earliest transaction in the history read. */
  earliest: ISODate | null;
}

export type SubscriptionState = "active" | "stopped" | "paused";

export interface SubscriptionAudit {
  key: string;
  seriesId: string | null;
  name: string;
  accountId: string | null;
  merchantKey: string | null;
  frequency: RecurringFrequency;
  state: SubscriptionState;
  /** Today's price: the latest charge's level, else the reference amount. */
  priceCents: Cents;
  /** A year at today's price. */
  yearlyCents: Cents;
  /** What was charged in the last 365 days. */
  paidYearCents: Cents;
  /** Price history, oldest first; empty when the charges don't read as a steady price. */
  levels: { priceCents: Cents; from: ISODate; to: ISODate; count: number }[];
  /** The latest change of price, when there was one. */
  change: { fromCents: Cents; toCents: Cents; date: ISODate; yearlyDeltaCents: Cents } | null;
  chargeCount: number;
  firstCharge: ISODate | null;
  lastCharge: ISODate | null;
  /**
   * The charge it's waiting for: the one after the last, while it runs. Before today when that
   * charge is a few days late (still running, not yet charged).
   */
  nextCharge: ISODate | null;
  /** A tracked amount that no longer matches today's price (positive). */
  staleTrackedCents: Cents | null;
  /** Signs still worth a look (those a "Keep it" quieted are left out). */
  flags: AuditFlag[];
}

/**
 * A tracked series' charges: the charges of the group on its account (any account when it has none)
 * whose merchant matches, its own merchant key first, then the group with the most charges within
 * half to double the tracked amount, then the latest. Null when no group matches.
 */
export function pickChargeGroup<G extends { accountId: string; merchantKey: string; charges: PricedCharge[] }>(
  series: { accountId: string | null; merchantKey: string | null; amountCents: Cents },
  groups: G[],
): G | null {
  let best: { g: G; exact: boolean; near: number; last: ISODate } | null = null;
  for (const g of groups) {
    if (series.accountId && g.accountId !== series.accountId) continue;
    if (!merchantKeysRelated(series.merchantKey, g.merchantKey)) continue;
    const near = chargesNear(g.charges, series.amountCents).length;
    if (!near) continue;
    const c = { g, exact: g.merchantKey === series.merchantKey, near, last: g.charges.at(-1)?.date ?? "" };
    if (better(c, best)) best = c;
  }
  return best?.g ?? null;
}

function better(c: { exact: boolean; near: number; last: string }, b: { exact: boolean; near: number; last: string } | null): boolean {
  if (!b) return true;
  if (c.exact !== b.exact) return c.exact;
  if (c.near !== b.near) return c.near > b.near;
  return c.last > b.last;
}

/** Charges between half and double a reference amount: other purchases at the merchant stay out. */
export function chargesNear(charges: PricedCharge[], referenceCents: Cents): PricedCharge[] {
  const ref = Math.abs(referenceCents);
  return charges.filter((c) => c.amountCents < 0 && Math.abs(c.amountCents) * 2 >= ref && Math.abs(c.amountCents) <= ref * 2);
}

function auditOne(s: SubscriptionInput, accounts: Map<string, AccountContext>, today: ISODate): SubscriptionAudit {
  const charges = s.charges;
  const steps = priceLevels(charges);
  const last = charges.at(-1) ?? null;
  const first = charges[0] ?? null;
  const priceCents = Math.abs(steps ? steps.levels.at(-1)!.amountCents : s.referenceCents);
  const levels = (steps?.levels ?? []).map((l) => ({ priceCents: Math.abs(l.amountCents), from: l.from, to: l.to, count: l.count }));
  const prev = levels.at(-2);
  const now = levels.at(-1);
  const change =
    prev && now
      ? { fromCents: prev.priceCents, toCents: now.priceCents, date: now.from, yearlyDeltaCents: (now.priceCents - prev.priceCents) * PER_YEAR[s.frequency] }
      : null;

  const state: SubscriptionState = !s.active ? "paused" : last && stillRunning(s.frequency, last.date, today) ? "active" : "stopped";
  const nextCharge = state === "active" && last ? nextOccurrence(s.frequency, PER_YEAR[s.frequency] <= 12 ? monthlyAnchor(charges.map((c) => c.date)) : last.date, addDays(last.date, 1)) : null;
  const staleTrackedCents = s.trackedCents !== null && steps && !samePrice(-priceCents, s.trackedCents) ? Math.abs(s.trackedCents) : null;
  const yearAgo = addDays(today, -365);

  const flags: AuditFlag[] = [];
  const ctx = s.accountId ? accounts.get(s.accountId) : undefined;
  if (state === "active") {
    if (change && change.toCents > change.fromCents && change.date > addDays(today, -RISE_DAYS)) flags.push({ kind: "price_up", since: change.date });
    if (ctx && ctx.otherOutflows === 0 && ctx.earliest && ctx.earliest <= addDays(today, -QUIET_DAYS)) {
      flags.push({ kind: "only_charge", since: addDays(today, -REVIEW_DAYS) });
    }
    if (first && first.date > addDays(today, -NEW_DAYS) && ctx?.earliest && diffDays(first.date, ctx.earliest) > 60) {
      flags.push({ kind: "new", since: first.date });
    }
    if (PER_YEAR[s.frequency] <= 4 && nextCharge && diffDays(nextCharge, today) <= RENEWAL_DAYS) {
      flags.push({ kind: "renews_soon", since: addDays(nextCharge, -RENEWAL_REVIEW_DAYS) });
    }
  } else if (state === "paused" && last && s.pausedOn && last.date > s.pausedOn) {
    flags.push({ kind: "charged_after_pause", since: last.date });
  }

  return {
    key: s.key,
    seriesId: s.seriesId,
    name: s.name,
    accountId: s.accountId,
    merchantKey: s.merchantKey,
    frequency: s.frequency,
    state,
    priceCents,
    yearlyCents: yearlyCost(s.frequency, priceCents),
    paidYearCents: -sumCents(charges.filter((c) => c.date > yearAgo).map((c) => c.amountCents)),
    levels,
    change,
    chargeCount: charges.length,
    firstCharge: first?.date ?? null,
    lastCharge: last?.date ?? null,
    nextCharge,
    staleTrackedCents,
    flags,
  };
}

/**
 * Audits every subscription: price, cost, changes and flags. Two running subscriptions of one
 * merchant are each flagged as a duplicate of the other. A "Keep it" (`reviewedOn`) quiets a
 * flag that arose on or before it; being charged after a pause is never quieted that way (resuming
 * it is the answer). Sorted by what a year costs, most first.
 */
export function auditSubscriptions(inputs: SubscriptionInput[], accounts: Map<string, AccountContext>, today: ISODate): SubscriptionAudit[] {
  const out = inputs.map((s) => auditOne(s, accounts, today));
  const running = out.filter((a) => a.state === "active");
  // The same service from two accounts, or twice at one price from the same account (two plans of
  // one company at different prices, say iCloud and Apple Music on one card, are two subscriptions).
  const twins = (a: SubscriptionAudit, b: SubscriptionAudit) =>
    b.key !== a.key &&
    merchantKeysRelated(a.merchantKey, b.merchantKey) &&
    (a.accountId !== b.accountId || samePrice(a.priceCents, b.priceCents));
  for (const a of running) {
    const twin = running.find((b) => twins(a, b));
    if (twin) a.flags.push({ kind: "duplicate", since: addDays(today, -REVIEW_DAYS), otherKey: twin.key });
  }
  const reviewed = new Map(inputs.map((s) => [s.key, s.reviewedOn]));
  for (const a of out) {
    const on = reviewed.get(a.key);
    if (on) a.flags = a.flags.filter((f) => f.kind === "charged_after_pause" || on < f.since);
  }
  return out.sort((a, b) => b.yearlyCents - a.yearlyCents || a.name.localeCompare(b.name));
}

export interface AuditTotals {
  /** Running subscriptions. */
  count: number;
  yearlyCents: Cents;
  monthlyCents: Cents;
  paidYearCents: Cents;
  rises: number;
  /** What the rises of the last year add to a year of them. */
  risesYearlyCents: Cents;
  worthALook: number;
}

export function auditTotals(audits: SubscriptionAudit[], today: ISODate): AuditTotals {
  const running = audits.filter((a) => a.state === "active");
  const yearly = sumCents(running.map((a) => a.yearlyCents));
  const rises = running.filter((a) => a.change && a.change.toCents > a.change.fromCents && a.change.date > addDays(today, -RISE_DAYS));
  return {
    count: running.length,
    yearlyCents: yearly,
    monthlyCents: divideCents(yearly, 12),
    paidYearCents: sumCents(audits.map((a) => a.paidYearCents)),
    rises: rises.length,
    risesYearlyCents: sumCents(rises.map((a) => a.change!.yearlyDeltaCents)),
    worthALook: audits.filter((a) => a.flags.length > 0).length,
  };
}
