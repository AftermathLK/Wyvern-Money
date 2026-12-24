/**
 * Where a person's 401(k) and HSA stand, from their own paystubs (pure): what's in each year, what
 * a usual check puts in, and the checks still to come this year and next. What those would add up to
 * is `contributions.ts`, worked out in the browser as the person tries other percents.
 */
import { addDays, diffDays, type ISODate } from "@/lib/dates";
import { percentBps, sumCents, type Cents } from "@/lib/money";
import type { PaystubField } from "@/lib/import/paystub";
import {
  LIMIT_SLACK,
  yearLimits,
  type ContributionPast,
  type ContributionPlan,
  type ContributionSettings,
  type ContributionYear,
  type Election,
  type PaceCheck,
} from "./contributions";
import { paydaysAhead, payOf, regularPay, type RegularPay } from "./paychecks";
import { distinctStubs, type PayStub } from "./pay-history";
import { byEmployer, deferredNow, inPayOrder, PAYROLL_LIMITS, yearTotal, type StubForMath } from "./paystubs";

/** The weeks of a year: a check a year on falls on the same weekday. */
const YEAR_DAYS = 364;
/** A check this much over the usual one has extra pay in it (a bonus, overtime). */
const EXTRA_PERCENT = 5;
/** How far a payday may be from the one a year before it. */
const SAME_CHECK_DAYS = 7;

const RETIREMENT = ["retirement", "roth"] as const satisfies readonly PaystubField[];
const yearOf = (s: { payDate: ISODate }) => Number(s.payDate.slice(0, 4));

/** The pay a 401(k) percent is taken on: without reimbursements, imputed income and the employer's HSA money. */
export function eligiblePay(s: StubForMath): Cents {
  return payOf(s).gross - (s.figures.imputed.current ?? 0) - (s.figures.employerHsa.current ?? 0);
}

/** A year's 401(k) after each stub, every job together, and by stub. */
function deferralsOf(stubs: readonly PayStub[]): { points: { date: ISODate; cents: Cents }[]; at: Map<string, Cents> } {
  const so = new Map<string, Cents>();
  const jobs = byEmployer(stubs).flatMap(({ employer, stubs: list }) => {
    const fields = RETIREMENT.map(() => 0);
    return list.map((s) => {
      RETIREMENT.forEach((k, i) => (fields[i] = s.figures[k].ytd ?? fields[i] + (s.figures[k].current ?? 0)));
      return { id: s.id, date: s.payDate, employer, cents: sumCents(fields) };
    });
  });
  const points: { date: ISODate; cents: Cents }[] = [];
  const at = new Map<string, Cents>();
  for (const p of jobs.sort((a, b) => a.date.localeCompare(b.date))) {
    so.set(p.employer, p.cents);
    const cents = sumCents(so.values());
    at.set(p.id, cents);
    if (cents !== (points.at(-1)?.cents ?? 0)) points.push({ date: p.date, cents });
  }
  return { points, at };
}

/** A figure over a year's stubs, every job together. */
const total = (stubs: readonly PayStub[], fields: readonly PaystubField[]) =>
  sumCents(byEmployer(stubs).flatMap((g) => fields.map((k) => yearTotal(g.stubs.map((s) => s.figures[k])))));

/** The percent (or amount) a full check puts in, as earlier ones tell them apart; `full` newest first. */
function electionOf(full: readonly StubForMath[]): Election | null {
  const [newest, ...rest] = full;
  if (!newest) return null;
  const pay = eligiblePay(newest);
  const cents = deferredNow(newest);
  if (pay <= 0 || cents <= 0) return null;
  const exact = percentBps(cents, pay);
  // "18.99%" is 19% of pay after rounding and odd lines.
  const quarter = Math.round(exact / 25) * 25;
  const bps = quarter > 0 && Math.abs(exact - quarter) <= 5 ? quarter : exact;
  const percent: Election = { kind: "percent", bps };
  const amount: Election = { kind: "amount", cents };
  for (const s of rest.slice(0, 12)) {
    const other = eligiblePay(s);
    if (other <= 0 || Math.abs(other - pay) * 50 <= pay) continue;
    if (Math.abs(percentBps(deferredNow(s), other) - exact) <= 10) return percent;
    if (Math.abs(deferredNow(s) - cents) <= LIMIT_SLACK) return amount;
  }
  return bps % 50 === 0 ? percent : amount;
}

/**
 * Pay on top of the usual check over the last year of stubs, on the checks a year (or two) on. A check
 * whose extra pay no 401(k) came out of is left out: the plan doesn't take it from bonuses.
 */
function addExtra(checks: PaceCheck[], pay: RegularPay<PayStub>, atLimit: (s: PayStub) => boolean, usualPay: Cents): void {
  const since = addDays(pay.last.payDate, -YEAR_DAYS);
  const plain = pay.regular.filter((s) => !atLimit(s) && deferredNow(s) > 0 && Math.abs(eligiblePay(s) - usualPay) * 100 <= usualPay * 10);
  for (const s of pay.regular) {
    const extra = eligiblePay(s) - usualPay;
    if (s.payDate <= since || extra * 100 <= usualPay * EXTRA_PERCENT) continue;
    if (!atLimit(s)) {
      const like = plain.reduce<PayStub | null>((best, p) => (!best || Math.abs(diffDays(p.payDate, s.payDate)) < Math.abs(diffDays(best.payDate, s.payDate)) ? p : best), null);
      if (like && percentBps(deferredNow(s), eligiblePay(s)) * 10 < percentBps(deferredNow(like), eligiblePay(like)) * 8) continue;
    }
    for (const years of [1, 2]) {
      const day = addDays(s.payDate, YEAR_DAYS * years);
      const off = (c: PaceCheck) => Math.abs(diffDays(c.date, day));
      const near = checks.reduce<PaceCheck | null>((best, c) => (off(c) <= SAME_CHECK_DAYS && (!best || off(c) < off(best)) ? c : best), null);
      if (near) near.extra += extra;
    }
  }
}

/** Where the 401(k) and the HSA stand; null when no stub shows either. */
export function contributionPlan(all: readonly PayStub[], settings: ContributionSettings, today: ISODate): ContributionPlan | null {
  const stubs = inPayOrder(distinctStubs(all));
  const used = (list: readonly PayStub[], fields: readonly PaystubField[]) =>
    list.some((s) => fields.some((k) => (s.figures[k].current ?? 0) > 0 || (s.figures[k].ytd ?? 0) > 0));
  if (!used(stubs, [...RETIREMENT, "hsa", "employerHsa"])) return null;

  const thisYear = Number(today.slice(0, 4));
  const inYear = new Map<number, PayStub[]>();
  for (const s of stubs) inYear.set(yearOf(s), [...(inYear.get(yearOf(s)) ?? []), s]);
  const sums = new Map([...inYear].map(([year, list]) => [year, { ...deferralsOf(list), retirement: total(list, RETIREMENT) }]));
  const catchingUp = [...sums].some(([year, y]) => !!PAYROLL_LIMITS[year] && y.retirement > PAYROLL_LIMITS[year].deferral + LIMIT_SLACK);
  const limitsIn = (year: number) => yearLimits(year, settings, catchingUp);

  /** Nothing (or not all of it) came out because the year's limit was reached: the plain one, or with catch-up. */
  const atLimit = (s: PayStub): boolean => {
    const { deferral, catchUp } = limitsIn(yearOf(s));
    const at = sums.get(yearOf(s))!.at.get(s.id) ?? 0;
    return deferral !== null && (at >= deferral - LIMIT_SLACK || (catchUp > 0 && Math.abs(at - (deferral - catchUp)) <= LIMIT_SLACK));
  };
  const reached = (year: number): ISODate | null => {
    const { deferral } = limitsIn(year);
    return deferral === null ? null : (sums.get(year)?.points.find((p) => p.cents >= deferral - LIMIT_SLACK)?.date ?? null);
  };

  // The job whose checks to come are planned: of those still paying, the one with the largest usual check.
  const jobs = byEmployer(stubs)
    .flatMap((g) => {
      const pay = regularPay(g.stubs, { today });
      return pay ? [{ employer: g.employer, pay, usualPay: eligiblePay(pay.usual) }] : [];
    })
    .sort((a, b) => b.usualPay - a.usualPay);
  const main = jobs[0] ?? null;

  let election: Election | null = null;
  let stopped = false;
  let hsaPerCheck: Cents = 0;
  let checks: PaceCheck[] = [];
  let moved: ContributionPlan["moved"] = null;
  if (main) {
    const { pay, usualPay } = main;
    const newest = [...pay.regular].reverse();
    const full = newest.filter((s) => !atLimit(s));
    // Nothing out of the newest check, with room left: the person stopped.
    if (atLimit(pay.last) || deferredNow(pay.last) > 0) election = electionOf(full.filter((s) => deferredNow(s) > 0));
    stopped = yearOf(pay.last) === thisYear && deferredNow(pay.last) <= 0;
    hsaPerCheck = newest.slice(0, 2).find((s) => (s.figures.hsa.current ?? 0) > 0)?.figures.hsa.current ?? 0;
    const days = paydaysAhead(pay, `${thisYear + 1}-12-31`);
    moved = days.find((p) => p.date.slice(0, 4) !== p.due.slice(0, 4) && p.date >= today) ?? null;
    checks = days.map((p) => ({ date: p.date, pay: usualPay, extra: 0 }));
    if (election?.kind === "percent") addExtra(checks, pay, atLimit, usualPay);
  }

  const asOf = stubs[stubs.length - 1].payDate;
  const employerHsa = (year: number) => total(inYear.get(year) ?? [], ["employerHsa"]);
  // The employer's HSA money: what last year's stubs after this point in the year brought, never past last year's whole.
  const expected = !main
    ? 0
    : Math.min(
        sumCents((inYear.get(thisYear - 1) ?? []).filter((s) => addDays(s.payDate, YEAR_DAYS) > asOf).map((s) => s.figures.employerHsa.current ?? 0)),
        Math.max(0, employerHsa(thisYear - 1) - employerHsa(thisYear)),
      );
  const hsaExpected = (year: number) => (year === thisYear ? expected : year > thisYear && main ? employerHsa(thisYear) + expected : 0);

  const yearOn = (year: number): ContributionYear => {
    const list = inYear.get(year) ?? [];
    return {
      year,
      limits: limitsIn(year),
      retirement: sums.get(year)?.retirement ?? 0,
      hsaOwn: total(list, ["hsa"]),
      hsaEmployer: employerHsa(year),
      hsaExpected: hsaExpected(year),
      points: sums.get(year)?.points ?? [],
      reachedOn: reached(year),
      checks: checks.filter((c) => c.date.startsWith(String(year))),
    };
  };
  const past = [...inYear.keys()]
    .filter((y) => y < thisYear)
    .sort((a, b) => b - a)
    .map((year): ContributionPast => {
      const y = yearOn(year);
      const last = inYear.get(year)!.at(-1)!.payDate;
      return {
        year,
        retirement: y.retirement,
        limit: y.limits.deferral,
        reachedOn: y.reachedOn,
        hsaOwn: y.hsaOwn,
        hsaEmployer: y.hsaEmployer,
        through: last < `${year}-12-01` ? last : null,
      };
    })
    .filter((y) => y.retirement > 0 || y.hsaOwn > 0 || y.hsaEmployer > 0);

  const lately = stubs.filter((s) => yearOf(s) >= thisYear - 1);
  return {
    stubs: stubs.length,
    asOf,
    employer: main?.employer ?? null,
    others: jobs.slice(1).map((j) => j.employer),
    hasRetirement: used(lately, RETIREMENT),
    hasHsa: used(lately, ["hsa", "employerHsa"]),
    usualPay: main?.usualPay ?? 0,
    election,
    stopped,
    hsaPerCheck,
    moved,
    years: [yearOn(thisYear), yearOn(thisYear + 1)],
    past,
  };
}
