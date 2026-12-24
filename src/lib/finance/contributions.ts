/**
 * 401(k) and HSA pace (plain module: browser + server): a year's limits for one person, what the
 * checks still to come would put in, when that reaches the limit, and how much a check would reach it
 * on the last one. Integer cents; percents in basis points. Estimates from past checks: raises
 * aren't guessed, and extra pay counts only when the person leaves it on.
 */
import type { ISODate } from "@/lib/dates";
import { applyBps, parseMoneyToCents, sumCents, type Cents } from "@/lib/money";
import { payrollLimits } from "./paystubs";

export type HsaCoverage = "self" | "family";

/** What a person told the app about their limits. Nobody else sees it. */
export interface ContributionSettings {
  birthYear: number | null;
  hsaCoverage: HsaCoverage | null;
}

export const NO_SETTINGS: ContributionSettings = { birthYear: null, hsaCoverage: null };

/** Extra HSA money at 55 and over: set by law, not adjusted. */
const HSA_CATCH_UP: Cents = 100_000;
/** Within a dollar of the limit counts as reaching it (a percent of pay rounds each check). */
export const LIMIT_SLACK: Cents = 100;

export interface YearLimits {
  /** The 401(k) limit, catch-up included; null for a year with no known limit. */
  deferral: Cents | null;
  /** The part of it that is catch-up. */
  catchUp: Cents;
  /** The HSA limit, the employer's money included; null until the coverage is picked. */
  hsa: Cents | null;
  hsaCatchUp: Cents;
  /** The year these limits are really for, when the one asked about isn't announced yet. */
  from: number | null;
}

/** A year's limits for one person. `catchingUp`: their stubs show more than the plain limit, so they are 50 or over. */
export function yearLimits(year: number, settings: ContributionSettings, catchingUp = false): YearLimits {
  const l = payrollLimits(year);
  if (!l) return { deferral: null, catchUp: 0, hsa: null, hsaCatchUp: 0, from: null };
  const age = settings.birthYear === null ? null : year - settings.birthYear;
  const catchUp = age === null ? (catchingUp ? l.catchUp : 0) : age < 50 ? 0 : age >= 60 && age <= 63 ? l.catchUp60 : l.catchUp;
  const hsaCatchUp = age !== null && age >= 55 ? HSA_CATCH_UP : 0;
  const base = settings.hsaCoverage === null ? null : settings.hsaCoverage === "family" ? l.hsaFamily : l.hsaSelf;
  return {
    deferral: l.deferral + catchUp,
    catchUp,
    hsa: base === null ? null : base + hsaCatchUp,
    hsaCatchUp: base === null ? 0 : hsaCatchUp,
    from: l.year === year ? null : l.year,
  };
}

/** How much goes in each check: a percent of the pay, or an amount. */
export type Election = { kind: "percent"; bps: number } | { kind: "amount"; cents: Cents };

/** A check still to come: the usual pay a percent is taken on, and what checks around it paid on top a year before. */
export interface PaceCheck {
  date: ISODate;
  pay: Cents;
  extra: Cents;
}

export interface Pace {
  /** In by the year's end. */
  total: Cents;
  /** The check that reaches the limit; null when none does. */
  reachedOn: ISODate | null;
  /** Checks after that one, which put nothing in. */
  after: number;
  /** What's in after each check. */
  points: { date: ISODate; cents: Cents }[];
}

const payOn = (c: PaceCheck, withExtra: boolean) => c.pay + (withExtra ? c.extra : 0);

/** What an election puts in from one check, before the limit. */
export function fromCheck(election: Election, pay: Cents): Cents {
  return election.kind === "percent" ? applyBps(pay, election.bps) : election.cents;
}

/** What the checks to come put in at this election, starting from what's already in. */
export function pace(from: Cents, limit: Cents | null, checks: readonly PaceCheck[], election: Election, withExtra: boolean): Pace {
  let total = from;
  let reachedOn: ISODate | null = null;
  let after = 0;
  const points: Pace["points"] = [];
  for (const c of checks) {
    if (limit !== null && total >= limit - LIMIT_SLACK) after++;
    else {
      total += fromCheck(election, payOn(c, withExtra));
      if (limit !== null) {
        total = Math.min(total, limit);
        if (total >= limit - LIMIT_SLACK) reachedOn = c.date;
      }
    }
    points.push({ date: c.date, cents: total });
  }
  return { total, reachedOn, after, points };
}

/**
 * The election that reaches the limit on the last check: a percent to a tenth, or an amount, rounded
 * up so it gets there. Null when nothing is left to put in, or no check (or no size of one) would do it.
 */
export function evenElection(from: Cents, limit: Cents, checks: readonly PaceCheck[], kind: Election["kind"], withExtra: boolean): Election | null {
  const left = limit - from;
  if (left <= LIMIT_SLACK || !checks.length) return null;
  if (kind === "amount") {
    const cents = Math.ceil(left / checks.length);
    return cents <= checks[0].pay ? { kind, cents } : null;
  }
  const pay = sumCents(checks.map((c) => payOn(c, withExtra)));
  if (pay <= 0) return null;
  const tenths = (BigInt(left) * 1000n + BigInt(pay) - 1n) / BigInt(pay);
  return tenths <= 1000n ? { kind, bps: Number(tenths) * 10 } : null;
}

export interface ElectionOption {
  election: Election;
  /** What comes out of a usual check now. */
  now: boolean;
  pace: Pace;
}

const sameElection = (a: Election, b: Election) => fromCheck(a, 1_000_000) === fromCheck(b, 1_000_000) && a.kind === b.kind;

/**
 * Elections worth comparing, the largest first: today's, and the whole percents on either side of the
 * one that finishes on the last check (an amount: that one itself).
 */
export function electionOptions(from: Cents, limit: Cents, checks: readonly PaceCheck[], now: Election | null, kind: Election["kind"], withExtra: boolean): ElectionOption[] {
  const even = evenElection(from, limit, checks, kind, withExtra);
  const size = (e: Election) => fromCheck(e, checks[0]?.pay ?? 0);
  const list: Election[] = now ? [now] : [];
  if (even?.kind === "amount") list.push(even);
  if (even?.kind === "percent") {
    for (const bps of [Math.ceil(even.bps / 100) * 100, Math.floor(even.bps / 100) * 100]) if (bps > 0) list.push({ kind: "percent", bps });
  }
  return list
    .filter((e, i) => list.findIndex((o) => sameElection(o, e)) === i)
    .sort((a, b) => size(b) - size(a))
    .map((election) => ({ election, now: !!now && sameElection(election, now), pace: pace(from, limit, checks, election, withExtra) }));
}

/** "1900" basis points → "19%", 1640 → "16.4%". */
export function formatPercent(bps: number): string {
  const [whole, part] = [Math.trunc(bps / 100), String(bps % 100).padStart(2, "0").replace(/0+$/, "")];
  return `${whole}${part ? `.${part}` : ""}%`;
}

/** A typed election: "17", "17.5%" (at most 100), or an amount. Null when it doesn't read as one. */
export function parseElection(text: string, kind: Election["kind"]): Election | null {
  if (kind === "amount") {
    const cents = parseMoneyToCents(text);
    return cents !== null && cents > 0 ? { kind, cents } : null;
  }
  const m = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*%?\s*$/.exec(text);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps > 0 && bps <= 10_000 ? { kind, bps } : null;
}

/* ------------------------------------------------------------------------------------------------ */
/* What the page gets                                                                               */
/* ------------------------------------------------------------------------------------------------ */

export interface ContributionYear {
  year: number;
  limits: YearLimits;
  /** In so far, off the stubs: pre-tax and Roth 401(k); HSA from the pay and from the employer. */
  retirement: Cents;
  hsaOwn: Cents;
  hsaEmployer: Cents;
  /** HSA money the employer hasn't put in yet this year, if it goes as the year before. */
  hsaExpected: Cents;
  /** The 401(k) so far after each stub that moved it. */
  points: { date: ISODate; cents: Cents }[];
  /** The stub whose total reached the 401(k) limit. */
  reachedOn: ISODate | null;
  checks: PaceCheck[];
}

export interface ContributionPast {
  year: number;
  retirement: Cents;
  limit: Cents | null;
  reachedOn: ISODate | null;
  hsaOwn: Cents;
  hsaEmployer: Cents;
  /** The last stub, when the year stops early here. */
  through: ISODate | null;
}

export interface ContributionPlan {
  stubs: number;
  /** The newest stub. */
  asOf: ISODate;
  /** Whose checks are planned ahead; null when the stubs show no regular pay coming in. */
  employer: string | null;
  /** Other jobs whose checks to come aren't counted. */
  others: string[];
  /** Any of it on the stubs of this year or last. */
  hasRetirement: boolean;
  hasHsa: boolean;
  /** The usual check's pay, as a 401(k) percent is taken on it. */
  usualPay: Cents;
  /** What the last full check put into the 401(k); null when the newest check, not at the limit, put in nothing. */
  election: Election | null;
  /** Nothing came out of this year's newest check (the limit, or the person's choice). */
  stopped: boolean;
  /** The HSA money out of a usual check. */
  hsaPerCheck: Cents;
  /** A payday on a holiday that lands in the year before: which day it's due, and when it's counted. */
  moved: { due: ISODate; date: ISODate } | null;
  /** This year and the next. */
  years: ContributionYear[];
  /** Earlier years, newest first. */
  past: ContributionPast[];
}
