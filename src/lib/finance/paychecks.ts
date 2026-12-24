/**
 * Paychecks ahead (pure, no I/O): the pay a person's saved paystubs point to, for the cash-flow
 * forecast. When the next paydays are, what each should bring in, and which account each part of it
 * goes to. Amounts are integer cents, dates ISO strings.
 *
 * A planned check is "like" a real one: the newest stub with the usual gross pay and the same 401(k)
 * standing. That matters because a check grows once the year's 401(k) limit is reached (or Social
 * Security stops at its wage base) and shrinks again in January, which an average of recent deposits
 * gets wrong. Raises and bonuses aren't guessed.
 */
import type { RecurringFrequency } from "@/lib/db/schema";
import { addDays, diffDays, monthEnd as lastDayOf, type ISODate } from "@/lib/dates";
import { grossCountsUntaxed, type PaystubDepositLine, type PaystubField } from "@/lib/import/paystub";
import { allocateCents, divideCents, sumCents, type Cents } from "@/lib/money";
import { businessDay } from "./business-days";
import { twoWeeksOrTwiceAMonth } from "./cadence";
import type { ForecastItem } from "./forecast";
import {
  byEmployer,
  deferredNow,
  inPayOrder,
  matchDeposits,
  namesAccount,
  PAYROLL_LIMITS,
  payrollLimits,
  yearTotal,
  type DepositCandidate,
  type StubForMath,
} from "./paystubs";
import { samePrice } from "./price-levels";
import { matchWindowDays, merchantKeysRelated, occurrencesBetween, stillRunning, type HistoryTx } from "./recurring";

/** Regular checks needed before the next ones are planned. */
export const MIN_CHECKS = 3;
/** The newest regular stub can be at most this old. */
export const STUB_MAX_AGE_DAYS = 120;
/** How far back a check may be copied from (a year and a bit, so last January's still counts). */
const LIKE_DAYS = 400;
/** A change in take-home smaller than this isn't worth pointing out. */
const NOTABLE_CENTS = 500;
/** Within this much of the year's 401(k) limit counts as reaching it. */
const LIMIT_SLACK_CENTS = 10_000;
/** A deposit from the payroll counts as pay when it is at least this share of the usual one (else a reimbursement). */
const PAY_SHARE_PERCENT = 40;

type PayFrequency = Extract<RecurringFrequency, "weekly" | "biweekly" | "semimonthly" | "monthly">;

/* ------------------------------------------------------------------------------------------------ */
/* Paydays                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

const yearOf = (d: ISODate) => Number(d.slice(0, 4));
const iso = (y: number, m: number, d: number): ISODate => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const EPOCH = "2000-01-03"; // a Monday
const mod = (n: number, m: number) => ((n % m) + m) % m;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export interface PaySchedule {
  frequency: PayFrequency;
  /** A payday the others are counted from. */
  anchor: ISODate;
  /** Twice a month, the second one on the last day of the month. */
  monthEnd?: boolean;
}

/** How often pay comes, read off past pay dates (sorted); null when irregular. */
export function paySchedule(payDates: readonly ISODate[]): PaySchedule | null {
  const dates = [...new Set(payDates)].slice(-10);
  if (dates.length < MIN_CHECKS) return null;
  const gaps = dates.slice(1).map((d, i) => diffDays(d, dates[i]));
  const gap = median(gaps);
  const mostly = (lo: number, hi: number) => gaps.filter((g) => g >= lo && g <= hi).length * 10 >= gaps.length * 6;
  const last = dates[dates.length - 1];

  if (gap >= 6 && gap <= 8) {
    // Every week: the dates share a weekday (a holiday moves one a day or so).
    const phase = (d: ISODate) => mod(diffDays(d, EPOCH), 7);
    const counts = new Map<number, number>();
    for (const d of dates) counts.set(phase(d), (counts.get(phase(d)) ?? 0) + 1);
    const [best, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
    return n * 10 >= dates.length * 6 ? { frequency: "weekly", anchor: dates.filter((d) => phase(d) === best).at(-1)! } : null;
  }
  if (gap >= 12 && gap <= 17) {
    const c = twoWeeksOrTwiceAMonth(dates);
    if (c.frequency === "biweekly") return c.onBps >= 6_000 ? { frequency: "biweekly", anchor: c.anchor } : null;
    return mostly(12, 19) && c.nearBps >= 6_000 ? { frequency: "semimonthly", anchor: c.anchor, monthEnd: c.monthEnd } : null;
  }
  if (mostly(26, 35)) {
    const day = Math.max(...dates.map((d) => Number(d.slice(8, 10))));
    // Counted from January, which has every day a month can.
    return { frequency: "monthly", anchor: iso(yearOf(last), 1, day) };
  }
  return null;
}

/* ------------------------------------------------------------------------------------------------ */
/* What a check brings in                                                                           */
/* ------------------------------------------------------------------------------------------------ */

/** One part of a check's net pay: the account's digits on the stub, and the account here it lands in. */
export interface PayLine {
  last4: string | null;
  cents: Cents;
  accountId: string | null;
}

export interface PaidStub extends StubForMath {
  lines: PayLine[];
}

/** A stub's pay without reimbursements, which don't repeat. */
export function payOf(s: StubForMath): { gross: Cents; net: Cents } {
  const untaxed = s.figures.untaxed.current ?? 0;
  const gross = s.figures.gross.current ?? 0;
  return {
    gross: untaxed && grossCountsUntaxed(s.figures) === true ? gross - untaxed : gross,
    net: (s.figures.net.current ?? 0) - untaxed,
  };
}

/** What gross pay counts but income tax isn't taken on. */
const PRE_TAX = ["retirement", "hsa", "medical", "dental", "vision", "benefits", "employerHsa"] as const satisfies readonly PaystubField[];

const ss = (s: StubForMath) => s.figures.socialSecurity.current ?? 0;
const incomeTax = (s: StubForMath) => (s.figures.federal.current ?? 0) + (s.figures.state.current ?? 0) + (s.figures.local.current ?? 0);

/** The year to date of some lines with each stub (`stubs` in pay order): their newest printed one and what came after it. */
function yearToDate(stubs: readonly PaidStub[], fields: readonly PaystubField[]): Map<PaidStub, Cents> {
  return new Map(
    stubs.map((s, i) => {
      const year = stubs.slice(0, i + 1).filter((x) => yearOf(x.payDate) === yearOf(s.payDate));
      return [s, sumCents(fields.map((k) => yearTotal(year.map((x) => x.figures[k]))))];
    }),
  );
}

/** Why a check differs from the one before it. */
export type PayChange = "deferral_starts" | "deferral_limit" | "ss_starts" | "ss_limit" | "usual";

export interface PlannedCheck {
  date: ISODate;
  netCents: Cents;
  parts: PayLine[];
  /** The stub it is worked out from. */
  like: ISODate;
  /** Difference from the check before it, when it is worth pointing out. */
  change: { cents: Cents; why: PayChange } | null;
}

export interface PayPlan {
  employer: string;
  frequency: PayFrequency;
  checks: PlannedCheck[];
  /** How a net pay divides between the accounts. */
  divide: (net: Cents) => PayLine[];
}

/**
 * How a check's net pay divides between accounts, from recent stubs: a part that stayed the same
 * while the net pay changed is a fixed amount, the rest goes to the others (in the proportions of the
 * newest stub). With nothing to tell them apart the largest part takes what's left.
 */
function splitter(stubs: readonly PaidStub[]): (net: Cents) => PayLine[] {
  const key = (l: PayLine) => l.accountId ?? l.last4 ?? "?";
  // A stub that names no account, before its deposit arrives, says nothing: an earlier one does.
  const newest = [...stubs].reverse().find((s) => s.lines.some((l) => key(l) !== "?"));
  if (!newest) return (net) => [{ last4: null, cents: net, accountId: null }];
  const shape = (s: PaidStub) => s.lines.map(key).sort().join("|");
  const total = (s: PaidStub) => sumCents(s.lines.map((l) => l.cents));
  const others = [...stubs]
    .reverse()
    .filter((s) => s !== newest && shape(s) === shape(newest) && total(s) !== total(newest))
    .slice(0, 5);
  const largest = newest.lines.reduce((best, l, i) => (l.cents > newest.lines[best].cents ? i : best), 0);
  let fixed = newest.lines.map((l, i) => (others.length ? others.some((s) => s.lines.some((x) => key(x) === key(l) && x.cents === l.cents)) : i !== largest));
  if (fixed.every(Boolean)) fixed = fixed.map((_, i) => i !== largest);
  return (net) => {
    const held = sumCents(newest.lines.filter((_, i) => fixed[i]).map((l) => l.cents));
    const weights = newest.lines.map((l, i) => (net > held && fixed[i] ? 0 : l.cents));
    const shares = allocateCents(net > held ? net - held : net, weights);
    return newest.lines.map((l, i) => ({ ...l, cents: net > held && fixed[i] ? l.cents : shares[i] }));
  };
}

export interface RegularPay<T extends StubForMath> extends PaySchedule {
  /** The checks that came on a payday, oldest first. */
  regular: T[];
  last: T;
  /** The check whose gross pay is the usual one. */
  usual: T;
}

/**
 * One employer's regular pay; null when the stubs don't show any that is still coming in. `lastSeen` is
 * the latest payroll deposit, so pay keeps being planned for someone who adds stubs only now and then.
 */
export function regularPay<T extends StubForMath>(all: readonly T[], opts: { today: ISODate; lastSeen?: ISODate | null }): RegularPay<T> | null {
  const paid = inPayOrder(all.filter((s) => payOf(s).gross > 0 && payOf(s).net > 0));
  const schedule = paySchedule(paid.map((s) => s.payDate));
  if (!schedule) return null;
  const { frequency, anchor } = schedule;
  const near = matchWindowDays(frequency);
  // On a payday, or on the business day a weekend or holiday moved one to (a Monday's to the Friday before).
  const regular = paid.filter(
    (s) =>
      occurrencesBetween(frequency, anchor, addDays(s.payDate, -near), addDays(s.payDate, near)).length > 0 ||
      occurrencesBetween(frequency, anchor, s.payDate, addDays(s.payDate, 5)).some((day) => businessDay(day) === s.payDate),
  );
  const last = regular[regular.length - 1];
  if (regular.length < MIN_CHECKS) return null;
  if (diffDays(opts.today, last.payDate) > STUB_MAX_AGE_DAYS) return null;
  if (!stillRunning(frequency, [last.payDate, opts.lastSeen ?? last.payDate].sort()[1], opts.today)) return null;

  // The usual gross: the newest two checks' when they agree, else the middle one of the last six.
  const recent = regular.slice(-6);
  const agree = samePrice(payOf(last).gross, payOf(regular[regular.length - 2]).gross);
  const middle = median(recent.map((s) => payOf(s).gross));
  const usual = agree
    ? last
    : [...recent].reverse().reduce((best, s) => (Math.abs(payOf(s).gross - middle) < Math.abs(payOf(best).gross - middle) ? s : best));
  return { ...schedule, regular, last, usual };
}

/** The paydays after the newest regular check, through `end`: the day pay lands, and the day it's due when a weekend or holiday moves it. */
export function paydaysAhead(pay: RegularPay<StubForMath>, end: ISODate): { date: ISODate; due: ISODate }[] {
  const { frequency, anchor, monthEnd, last } = pay;
  return occurrencesBetween(frequency, anchor, addDays(last.payDate, matchWindowDays(frequency) + 1), addDays(end, 10))
    .map((day) => {
      const due = monthEnd && day.slice(8) >= "28" ? lastDayOf(day.slice(0, 7)) : day;
      return { date: businessDay(due), due };
    })
    // The newest check's own payday, when a holiday moved it further than the window reaches.
    .filter((p) => p.date <= end && diffDays(p.date, last.payDate) > matchWindowDays(frequency));
}

/** One employer's checks after the newest regular stub, through `end`; null when there's no regular pay (see `regularPay`). */
export function planPaychecks(all: readonly PaidStub[], opts: { today: ISODate; end: ISODate; lastSeen?: ISODate | null }): PayPlan | null {
  const stubs = inPayOrder(all);
  const pay = regularPay(stubs, opts);
  if (!pay) return null;
  const { frequency, regular, last, usual } = pay;
  const gross = payOf(usual).gross;
  // Newest first: real checks with that gross pay.
  const alike = regular.filter((s) => diffDays(last.payDate, s.payDate) <= LIKE_DAYS && samePrice(payOf(s).gross, gross)).reverse();

  // 401(k): what comes out of a full check, and the year's cap (past the limit means catch-up contributions).
  const deferredWith = yearToDate(stubs, ["retirement", "roth"]);
  const ytdDeferred = (s: PaidStub) => deferredWith.get(s)!;
  const catchUp = stubs.some((s) => PAYROLL_LIMITS[yearOf(s.payDate)] && ytdDeferred(s) > PAYROLL_LIMITS[yearOf(s.payDate)].deferral);
  const deferralCap = (year: number) => {
    const l = payrollLimits(year);
    return l ? l.deferral + (catchUp ? l.catchUp : 0) : null;
  };
  const atLimit = (s: PaidStub) => {
    const cap = deferralCap(yearOf(s.payDate));
    return cap !== null && ytdDeferred(s) >= cap - LIMIT_SLACK_CENTS;
  };
  const full = atLimit(last)
    ? (alike.find((s) => !atLimit(s) && deferredNow(s) > 0) ?? [...regular].reverse().find((s) => !atLimit(s)) ?? null)
    : last;
  const fullGross = full ? payOf(full).gross : 0;
  const fullDeferral = full ? (samePrice(fullGross, gross) ? deferredNow(full) : scale(deferredNow(full), gross, fullGross)) : 0;
  const pretaxShare = full && deferredNow(full) > 0 ? (full.figures.retirement.current ?? 0) / deferredNow(full) : 1;

  // Social Security: the same, at the wage base.
  const ssCap = (year: number) => {
    const l = payrollLimits(year);
    return l ? divideCents(l.ssWageBase * 62, 1000) : null;
  };
  const ssWith = yearToDate(stubs, ["socialSecurity"]);
  const ytdSs = (s: PaidStub) => ssWith.get(s)!;
  const ssDone = (s: PaidStub) => {
    const cap = ssCap(yearOf(s.payDate));
    return cap !== null && ytdSs(s) >= cap - 100;
  };
  const fullSs = ss((ssDone(last) ? alike.find((s) => !ssDone(s)) : undefined) ?? usual);

  // Income tax saved per dollar of pre-tax 401(k), as the stubs show it: how much the tax differs
  // between the base check and the year's other checks with more or less taxable pay (the middle of
  // them, and only checks of a comparable size). With none to compare, the check's average rate.
  const taxable = (s: PaidStub) => payOf(s).gross - sumCents(PRE_TAX.map((k) => s.figures[k].current ?? 0));
  const marginal = (base: PaidStub) => {
    const own = taxable(base);
    if (own <= 0) return 0;
    const rates = regular
      .filter((s) => yearOf(s.payDate) === yearOf(base.payDate))
      .map((s) => ({ pay: taxable(s) - own, tax: incomeTax(s) - incomeTax(base) }))
      .filter((d) => Math.abs(d.pay) * 100 >= own * 4 && Math.abs(d.pay) * 100 <= own * 40)
      .map((d) => d.tax / d.pay)
      .sort((a, b) => a - b);
    const rate = rates.length ? rates[Math.floor((rates.length - 1) / 2)] : incomeTax(base) / own;
    return Math.min(0.5, Math.max(0, rate)) * pretaxShare;
  };

  /** Net pay of a usual check with this much 401(k) and Social Security taken out. */
  const netFor = (deferral: Cents, ssNow: Cents): { net: Cents; like: ISODate } => {
    const same = alike.filter((s) => Math.abs(deferredNow(s) - deferral) <= Math.max(100, Math.round(deferral / 100)) && (ss(s) > 0) === (ssNow > 0));
    // Each with its own Social Security put right: on the check that reaches the wage base the tax stops halfway.
    const nets = same.slice(0, 3).map((s) => payOf(s).net + (Math.abs(ss(s) - ssNow) > 100 ? ss(s) - ssNow : 0));
    if (same.length) return { net: nets.length < 2 || samePrice(nets[0], nets[1]) ? nets[0] : median(nets), like: same[0].payDate };
    const base = alike[0] ?? usual;
    const extra = deferral - deferredNow(base);
    const off = ss(base) - ssNow;
    return {
      net: payOf(base).net - Math.round(extra * (1 - marginal(base))) + (Math.abs(off) > 100 ? off : 0),
      like: base.payDate,
    };
  };

  const divide = splitter(regular);
  let year = yearOf(stubs[stubs.length - 1].payDate);
  // The most any of the year's stubs shows: a reimbursement check may print no year to date.
  const thisYear = stubs.filter((s) => yearOf(s.payDate) === year);
  let deferredSoFar = Math.max(...thisYear.map(ytdDeferred));
  let ssSoFar = Math.max(...thisYear.map(ytdSs));
  let prev = { net: payOf(last).net, deferral: deferredNow(last), ss: ss(last) };
  // An unusual last check (overtime, a bonus) is no yardstick: compare with a usual one.
  if (!samePrice(payOf(last).gross, gross)) prev = { net: netFor(deferredNow(usual), ss(usual)).net, deferral: deferredNow(usual), ss: ss(usual) };

  const checks: PlannedCheck[] = [];
  for (const { date } of paydaysAhead(pay, opts.end)) {
    if (yearOf(date) !== year) {
      year = yearOf(date);
      deferredSoFar = 0;
      ssSoFar = 0;
    }
    const cap = deferralCap(year);
    const deferral = cap === null ? fullDeferral : Math.min(fullDeferral, Math.max(0, cap - deferredSoFar));
    const wageCap = ssCap(year);
    const ssNow = wageCap === null ? fullSs : Math.min(fullSs, Math.max(0, wageCap - ssSoFar));
    deferredSoFar += deferral;
    ssSoFar += ssNow;
    const { net, like } = netFor(deferral, ssNow);
    const diff = net - prev.net;
    let why: PayChange = "usual";
    if (deferral - prev.deferral > 100) why = "deferral_starts";
    else if (prev.deferral - deferral > 100) why = "deferral_limit";
    else if (ssNow - prev.ss > 100) why = "ss_starts";
    else if (prev.ss - ssNow > 100) why = "ss_limit";
    checks.push({ date, netCents: net, parts: divide(net), like, change: Math.abs(diff) >= NOTABLE_CENTS ? { cents: diff, why } : null });
    prev = { net, deferral, ss: ssNow };
  }
  return { employer: last.employer, frequency, checks, divide };
}

/** `cents × a ÷ b`, rounded; products of two money amounts can pass 2^53, so integers only. */
function scale(cents: Cents, a: Cents, b: Cents): Cents {
  if (b === 0) return 0;
  return Number((BigInt(cents) * BigInt(a) * 2n + BigInt(b)) / (BigInt(b) * 2n));
}

/* ------------------------------------------------------------------------------------------------ */
/* Pay in the forecast                                                                              */
/* ------------------------------------------------------------------------------------------------ */

export interface SavedStub extends StubForMath {
  /** Where the stub says the net pay went (empty: one deposit, or not printed). */
  split: PaystubDepositLine[];
}

export interface PayAccount {
  id: string;
  /** Digits that identify it: its mask, numbers in its name. */
  digits: readonly string[];
  /** Checking, savings or cash that the forecast follows. */
  forecast: boolean;
}

/** A check on its way, for the forecast's paycheck list. */
export interface PayAhead {
  employer: string;
  date: ISODate;
  late: boolean;
  netCents: Cents;
  /** stub = a saved paystub whose deposit hasn't shown up yet; planned = worked out. */
  basis: "stub" | "planned";
  /** A check for reimbursements alone. */
  reimbursement: boolean;
  like: ISODate | null;
  change: PlannedCheck["change"];
  parts: PayLine[];
}

export interface PayForecast {
  items: ForecastItem[];
  ahead: PayAhead[];
  /** Past deposits that are the pay planned here: left out of detection and of usual deposits. */
  payIds: Set<string>;
  /** A tracked income series that is the pay planned here. */
  isPaySeries: (s: { accountId: string | null; merchantKey: string | null; amountCents: Cents }) => boolean;
}

/**
 * The pay coming into a person's accounts: saved stubs whose deposit hasn't arrived, then the checks
 * planned from them. Each past stub is first matched to the deposit(s) it became (`matchDeposits`),
 * which tells the account behind each part, and the payroll's name on that account's deposits.
 */
export function payForecast({
  stubs,
  history,
  accounts,
  today,
  end,
}: {
  stubs: readonly SavedStub[];
  history: readonly HistoryTx[];
  accounts: readonly PayAccount[];
  today: ISODate;
  end: ISODate;
}): PayForecast {
  const digits = new Map(accounts.map((a) => [a.id, a.digits]));
  const followed = new Set(accounts.filter((a) => a.forecast).map((a) => a.id));
  const inflows = history.filter((t) => t.amountCents > 0);
  const candidates: DepositCandidate[] = inflows.map((t) => ({
    id: t.id,
    date: t.date,
    accountId: t.accountId,
    amountCents: t.amountCents,
    accountDigits: digits.get(t.accountId) ?? [],
    isTransfer: t.isTransfer,
  }));
  const keyOf = new Map(inflows.map((t) => [t.id, t.merchantKey]));

  // Past stubs and the deposits they became.
  const taken = new Set<string>();
  const matched = [...stubs]
    .sort((a, b) => a.payDate.localeCompare(b.payDate))
    .map((s) => {
      const found = matchDeposits(s.figures.net.current, s.payDate, s.split, candidates, taken);
      for (const d of found) if (d.found) taken.add(d.found.id);
      return { ...s, found };
    });

  const items: ForecastItem[] = [];
  const ahead: PayAhead[] = [];
  const payIds = new Set<string>();
  /** Accounts the planned pay goes into, with the payroll's names and the usual amount there. */
  const covered = new Map<string, { keys: Set<string>; cents: Cents }[]>();
  const share = (cents: Cents, of: Cents) => cents * 100 >= of * PAY_SHARE_PERCENT;

  for (const group of byEmployer(matched)) {
    // The account behind each part: where it was found, the same digits on a newer or older stub, the
    // account with those digits, or the same place in another stub's list.
    const newestFirst = [...group.stubs].reverse();
    const byLast4 = new Map<string, string>();
    const byPlace = new Map<string, string>();
    for (const s of newestFirst) {
      s.found.forEach((d, i) => {
        if (!d.found) return;
        if (d.last4 && !byLast4.has(d.last4)) byLast4.set(d.last4, d.found.accountId);
        const place = `${s.found.length}#${i}`;
        if (!d.last4 && !byPlace.has(place)) byPlace.set(place, d.found.accountId);
      });
    }
    const accountFor = (last4: string | null, place: string): string | null => {
      if (!last4) return byPlace.get(place) ?? null;
      const named = accounts.filter((a) => namesAccount(last4, a.digits) === true);
      return byLast4.get(last4) ?? (named.length === 1 ? named[0].id : null);
    };
    const paid: (PaidStub & { found: (typeof group.stubs)[number]["found"] })[] = group.stubs.map((s) => {
      const parts = s.found.length ? s.found : [{ amountCents: s.figures.net.current ?? 0, last4: null, found: null }];
      return {
        ...s,
        lines: parts.map((d, i) => ({ last4: d.last4, cents: d.amountCents, accountId: d.found?.accountId ?? accountFor(d.last4, `${parts.length}#${i}`) })),
      };
    });

    // The payroll's name on each account's deposits, and the usual amount there.
    const regular = paid.filter((s) => payOf(s).gross > 0);
    const keys = new Map<string, Set<string>>();
    const usual = new Map<string, Cents>();
    for (const s of regular) {
      for (const l of s.lines) if (l.accountId) usual.set(l.accountId, l.cents);
      for (const d of s.found) {
        const key = d.found && keyOf.get(d.found.id);
        if (d.found && key) keys.set(d.found.accountId, (keys.get(d.found.accountId) ?? new Set()).add(key));
      }
    }
    const fromPayroll = (t: { accountId: string; merchantKey: string | null; amountCents: Cents }) =>
      share(t.amountCents, usual.get(t.accountId) ?? 0) && [...(keys.get(t.accountId) ?? [])].some((k) => merchantKeysRelated(k, t.merchantKey));
    const payroll = inflows.filter(fromPayroll);
    const lastSeen = payroll.map((t) => t.date).sort().at(-1) ?? null;
    const plan = planPaychecks(paid, { today, end, lastSeen });
    const window = plan ? matchWindowDays(plan.frequency) : 3;

    // Saved stubs paid in the last few days or ahead, whose deposit isn't here yet.
    for (const s of paid) {
      if (s.payDate < addDays(today, -3) || s.payDate > end) continue;
      const unseen = s.lines.filter((_, i) => !s.found[i]?.found);
      if (!unseen.length) continue;
      // A stub that doesn't say where it's going goes where the others went.
      const parts = plan && unseen.every((p) => !p.accountId && !p.last4) ? plan.divide(sumCents(unseen.map((p) => p.cents))) : unseen;
      ahead.push({
        employer: s.employer,
        date: s.payDate,
        late: s.payDate < today,
        netCents: sumCents(parts.map((p) => p.cents)),
        basis: "stub",
        reimbursement: payOf(s).gross === 0,
        like: null,
        change: null,
        parts,
      });
    }

    if (!plan) continue;
    const into = new Set(plan.checks.flatMap((c) => c.parts.flatMap((p) => (p.accountId && followed.has(p.accountId) ? [p.accountId] : []))));
    for (const id of into) covered.set(id, [...(covered.get(id) ?? []), { keys: keys.get(id) ?? new Set(), cents: usual.get(id) ?? 0 }]);
    const stubDeposits = new Set(regular.flatMap((s) => s.found.flatMap((d) => (d.found ? [d.found.id] : []))));
    for (const t of inflows) if (into.has(t.accountId) && (stubDeposits.has(t.id) || fromPayroll(t))) payIds.add(t.id);

    // Planned checks, less any part that already arrived (a deposit often lands a day early).
    const arrived = new Set<string>();
    for (const c of plan.checks) {
      if (c.date < addDays(today, -window)) continue;
      const parts = c.parts.filter((p) => {
        const hit = payroll.find(
          (t) =>
            t.accountId === p.accountId &&
            !taken.has(t.id) &&
            !arrived.has(t.id) &&
            Math.abs(diffDays(t.date, c.date)) <= window &&
            t.amountCents * 2 >= p.cents &&
            t.amountCents <= p.cents * 2,
        );
        if (hit) arrived.add(hit.id);
        return !hit;
      });
      if (!parts.length) continue;
      ahead.push({
        employer: plan.employer,
        date: c.date,
        late: c.date < today,
        netCents: sumCents(parts.map((p) => p.cents)),
        basis: "planned",
        reimbursement: false,
        like: c.like,
        change: c.change,
        parts,
      });
    }
  }

  ahead.sort((a, b) => a.date.localeCompare(b.date) || b.netCents - a.netCents);
  for (const a of ahead) {
    for (const p of a.parts) {
      if (!p.accountId || !followed.has(p.accountId) || p.cents <= 0) continue;
      items.push({
        accountId: p.accountId,
        date: a.late ? today : a.date,
        amountCents: p.cents,
        label: `${a.employer} ${a.reimbursement ? "reimbursement" : "pay"}`,
        kind: "income",
        source: "paystub",
        late: a.late,
      });
    }
  }

  return {
    items,
    ahead,
    payIds,
    isPaySeries: (s) =>
      s.amountCents > 0 &&
      [...covered].some(
        ([accountId, list]) =>
          (!s.accountId || s.accountId === accountId) &&
          list.some((x) => share(s.amountCents, x.cents) && [...x.keys].some((k) => merchantKeysRelated(k, s.merchantKey))),
      ),
  };
}
