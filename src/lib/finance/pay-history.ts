/**
 * Pay over the years, from one person's own paystubs (pure; plain module, browser + server): what
 * each year paid and what it was for, where it went, the raises, and the bonuses. Integer cents;
 * rates are decimal strings. Everything comes off the stubs: nothing is projected.
 */
import { addDays, diffDays, type ISODate } from "@/lib/dates";
import { classifyPaystubLabel, grossCountsUntaxed, type PaystubEarning, type PaystubField, type PaystubFigures } from "@/lib/import/paystub";
import { centsToDecimalString, decimalToCents, formatCents, percentBps, sumCents, type Cents } from "@/lib/money";
import { paySchedule } from "./paychecks";
import { byEmployer, samePaystub, yearTotal, type StubForMath } from "./paystubs";

export interface PayStub extends StubForMath {
  /** Its earnings box's lines; empty when they weren't read. */
  earnings: readonly PaystubEarning[];
}

/* ------------------------------------------------------------------------------------------------ */
/* What a line of pay is                                                                            */
/* ------------------------------------------------------------------------------------------------ */

/**
 * regular: hours worked and paid time off · extra: overtime, on-call, shift pay · bonus: bonuses,
 * incentives, stipends · other: pay that fits none of them · notPay: money that isn't pay
 * (reimbursements) or isn't paid out (imputed income, the employer's HSA money).
 */
export type PayKind = "regular" | "extra" | "bonus" | "other" | "notPay";

export const PAY_KIND_LABELS: Record<PayKind, string> = {
  regular: "Regular pay",
  extra: "Overtime & on-call",
  bonus: "Bonuses & incentives",
  other: "Other pay",
  notPay: "Not counted as pay",
};

const ONE_OFF_RE = /pay\W?out|cash\W?out|severance|\bretro|adjust|settlement/;
const BONUS_RE = /bonus|\bbns\b|incentive|\bincent\b|\binc\b|commission|\bcomm\b|award|stipend|\bspiff|\bspot\b|sign\W?on|retention|profit\W?shar|gain\W?shar|referral|\brsu\b|lump\W?sum|\bgift/;
const EXTRA_RE = /over\W?time|\bo\W?t\b|on\W?call|double\W?time|\bdbl\b|differential|\bdiff\b|\bshift\b|call\W?back|call\W?in|stand\W?by|premium|\bprem\b|weekend|\bnights?\b|(?:holiday|hol) work|\btips?\b/;
const REGULAR_RE =
  /regular|\breg\b|salary|\bbase\b|hourly|\bwages?\b|holiday|\bhol\b|vacation|\bvac\b|\bp\W?t\W?o\b|\bato\b|time off|\bsick\b|bereave|funeral|\bjury\b|leave|personal|floating|training|orientation|education|meeting|\bpay\b/;

export function payKind(e: Pick<PaystubEarning, "label" | "untaxed">): PayKind {
  const as = classifyPaystubLabel(e.label, { section: "earnings" });
  if (e.untaxed || as === "imputed" || as === "employerHsa" || as === "untaxed") return "notPay";
  const l = e.label.toLowerCase();
  if (ONE_OFF_RE.test(l)) return "other";
  if (BONUS_RE.test(l)) return "bonus";
  if (EXTRA_RE.test(l)) return "extra";
  return REGULAR_RE.test(l) ? "regular" : "other";
}

/* ------------------------------------------------------------------------------------------------ */
/* A year's pay                                                                                     */
/* ------------------------------------------------------------------------------------------------ */

export interface PayLineTotal {
  label: string;
  kind: PayKind;
  cents: Cents;
}

export interface PayYear {
  year: number;
  /** Gross pay less what isn't pay (reimbursements) or isn't paid out (imputed income, the employer's HSA money). */
  earned: Cents;
  regular: Cents;
  extra: Cents;
  bonus: Cents;
  /** Pay on a line that fits none of those. */
  other: Cents;
  /** Pay no earnings line here explains (stubs saved without their lines); can't be negative. */
  unlisted: Cents;
  taxes: Cents;
  /** 401(k) and other plans, before tax and Roth. */
  retirement: Cents;
  /** Health, dental, vision, HSA and other pre-tax benefits. */
  benefits: Cents;
  /** Other deductions, after tax. */
  deductions: Cents;
  /** What's left of `earned`. */
  takeHome: Cents;
  /** Every line of pay added up over the year, the largest first within its kind. */
  lines: PayLineTotal[];
  /** The first stub of a first year whose January isn't here; null otherwise. */
  since: ISODate | null;
  /** The last stub counted. */
  through: ISODate;
  /** The year isn't over (or its last stubs aren't here): its figures are "so far". */
  partial: boolean;
  /** Against the year before, or for a year so far against the same time last year; null when either isn't whole. */
  changeBps: number | null;
  changeFrom: "year" | "same time" | null;
}

const TAXES: readonly PaystubField[] = ["federal", "state", "local", "socialSecurity", "medicare", "otherTax"];
const RETIREMENT: readonly PaystubField[] = ["retirement", "roth"];
const BENEFITS: readonly PaystubField[] = ["medical", "dental", "vision", "hsa", "benefits"];

const byDate = <T extends { payDate: ISODate }>(a: T, b: T) => a.payDate.localeCompare(b.payDate);
const yearOf = (s: { payDate: ISODate }) => Number(s.payDate.slice(0, 4));

type Totals = Omit<PayYear, "year" | "since" | "through" | "partial" | "changeBps" | "changeFrom">;

/** One label's figures on a stub: printed on two lines (two rates), the amounts add up; a year to date repeated on both counts once. */
function labelOn(stub: PayStub, key: string): { current: Cents | null; ytd: Cents | null } {
  const lines = stub.earnings.filter((e) => e.label.toLowerCase() === key);
  const amounts = lines.map((e) => e.cents).filter((c): c is Cents => c !== null);
  const toDate = [...new Set(lines.map((e) => e.ytd).filter((c): c is Cents => c !== null))];
  return { current: amounts.length ? sumCents(amounts) : null, ytd: toDate.length ? sumCents(toDate) : null };
}

/** One employer's stubs of one year, in date order. */
function employerTotals(stubs: readonly PayStub[]): Totals {
  const figure = (k: keyof PaystubFigures) => yearTotal(stubs.map((s) => s.figures[k]));
  const all = (fields: readonly PaystubField[]) => sumCents(fields.map(figure));
  // Reimbursements paid on top of gross pay were never in it.
  const counted = [...stubs].reverse().reduce<boolean | null>((found, s) => found ?? grossCountsUntaxed(s.figures), null);
  const earned = figure("gross") - figure("imputed") - figure("employerHsa") - (counted === false ? 0 : figure("untaxed"));

  const labels = new Map<string, PaystubEarning>();
  for (const s of stubs) for (const e of s.earnings) labels.set(e.label.toLowerCase(), e);
  const lines = [...labels].map(([key, e]) => ({ label: e.label, kind: payKind(e), cents: yearTotal(stubs.map((s) => labelOn(s, key))) })).filter((l) => l.cents !== 0);
  const of = (kind: PayKind) => sumCents(lines.filter((l) => l.kind === kind).map((l) => l.cents));
  const [regular, extra, bonus, other] = [of("regular"), of("extra"), of("bonus"), of("other")];

  const taxes = all(TAXES);
  const retirement = all(RETIREMENT);
  const benefits = all(BENEFITS);
  const deductions = figure("afterTax");
  return {
    earned,
    regular,
    extra,
    bonus,
    other,
    unlisted: Math.max(0, earned - regular - extra - bonus - other),
    taxes,
    retirement,
    benefits,
    deductions,
    takeHome: earned - taxes - retirement - benefits - deductions,
    lines,
  };
}

const KIND_ORDER: readonly PayKind[] = ["regular", "extra", "bonus", "other", "notPay"];

/** Every employer's stubs of one year. */
function totalsOf(stubs: readonly PayStub[]): Totals {
  const parts = byEmployer(stubs).map((g) => employerTotals(g.stubs));
  const sum = (k: Exclude<keyof Totals, "lines">) => sumCents(parts.map((p) => p[k]));
  const lines = new Map<string, PayLineTotal>();
  for (const l of parts.flatMap((p) => p.lines)) {
    const key = `${l.kind}|${l.label.toLowerCase()}`;
    lines.set(key, { ...l, cents: (lines.get(key)?.cents ?? 0) + l.cents });
  }
  return {
    earned: sum("earned"),
    regular: sum("regular"),
    extra: sum("extra"),
    bonus: sum("bonus"),
    other: sum("other"),
    unlisted: sum("unlisted"),
    taxes: sum("taxes"),
    retirement: sum("retirement"),
    benefits: sum("benefits"),
    deductions: sum("deductions"),
    takeHome: sum("takeHome"),
    lines: [...lines.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.cents - a.cents),
  };
}

/** Last year's pay up to the same time of year: pay dates move a day or two from one year to the next. */
const SAME_TIME_SLACK = 3;

/** Each year with pay, newest first. */
export function payYears(stubs: readonly PayStub[], today: ISODate): PayYear[] {
  const sorted = [...stubs].sort(byDate);
  if (!sorted.length) return [];
  const thisYear = Number(today.slice(0, 4));
  const first = sorted[0].payDate;
  const inYear = new Map<number, PayStub[]>();
  for (const s of sorted) inYear.set(yearOf(s), [...(inYear.get(yearOf(s)) ?? []), s]);
  const partial = (y: number) => y >= thisYear || inYear.get(y)!.at(-1)!.payDate < `${y}-12-01`;
  /** Its January is here too (or the year before): a first year may have begun mid-year. */
  const fromStart = (y: number) => first < `${y}-02-01`;

  const years: PayYear[] = [];
  for (const [year, list] of inYear) {
    const t = totalsOf(list);
    if (t.earned <= 0) continue;
    const before = inYear.get(year - 1);
    let base: Cents | null = null;
    let changeFrom: PayYear["changeFrom"] = null;
    if (before && fromStart(year - 1)) {
      if (!partial(year) && !partial(year - 1)) {
        base = totalsOf(before).earned;
        changeFrom = "year";
      } else if (year === thisYear && !partial(year - 1)) {
        const last = [...list].reverse().find((s) => s.figures.gross.current !== 0) ?? list.at(-1)!;
        const sameDay = addDays(`${year - 1}${last.payDate.slice(4)}`, SAME_TIME_SLACK);
        const upTo = before.filter((s) => s.payDate <= sameDay);
        if (upTo.length && diffDays(sameDay, upTo.at(-1)!.payDate) <= 35) {
          base = totalsOf(upTo).earned;
          changeFrom = "same time";
        }
      }
    }
    const changeBps = base !== null && base > 0 ? percentBps(t.earned - base, base) : null;
    const since = fromStart(year) ? null : list[0].payDate;
    years.push({ year, ...t, since, through: list.at(-1)!.payDate, partial: partial(year), changeBps, changeFrom: changeBps === null ? null : changeFrom });
  }
  return years.sort((a, b) => b.year - a.year);
}

/* ------------------------------------------------------------------------------------------------ */
/* Raises                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

export interface RateStep {
  /** The first and last pay dates at this rate. */
  from: ISODate;
  to: ISODate;
  /** An hour's pay, or a check's regular pay, as a decimal string. */
  rate: string;
  /** Against the rate before it; null for the first. */
  changeBps: number | null;
  checks: number;
}

export interface PayRates {
  employer: string;
  unit: "hour" | "check";
  /** Oldest first. */
  steps: RateStep[];
  /** The latest rate against the first; null with one rate. */
  overallBps: number | null;
  /** The latest rate over a year: 2,080 hours, or a year of checks. */
  yearCents: Cents | null;
  /** Checks a year, as the pay dates have it. */
  checksPerYear: number | null;
  /** The last stub is recent: this is today's rate. */
  current: boolean;
}

const HOURS_PER_YEAR = 2080;
/** An employer's last stub this long ago: no longer today's pay. */
const CURRENT_DAYS = 60;

const scaled = (rate: string): number => {
  const [w, f = ""] = rate.split(".");
  return Number(w) * 10_000 + Number(f.slice(0, 4).padEnd(4, "0"));
};
const bpsBetween = (a: string, b: string): number => Math.round(((scaled(b) - scaled(a)) * 10_000) / scaled(a));

/** "30.5" → "$30.50", "31.2575" → "$31.2575". */
export function formatRate(rate: string, currency: string): string {
  const [w, f = ""] = rate.split(".");
  return formatCents(decimalToCents(`${w}.${f.slice(0, 2).padEnd(2, "0")}`), { currency }) + f.slice(2).replace(/0+$/, "");
}

interface RatePoint {
  date: ISODate;
  rate: string;
}

/** The hourly rate on a stub: of the regular lines that print one, the one with the most hours. */
function hourlyOn(stub: PayStub): RatePoint | null {
  const lines = stub.earnings.filter((e) => e.rate && e.hours && (e.cents ?? 0) > 0 && payKind(e) === "regular");
  if (!lines.length) return null;
  // Worked hours before time off, which some stubs pay at another rate.
  const worked = lines.filter((e) => /regular|\breg\b|salary|\bbase\b|hourly|\bwages?\b/i.test(e.label));
  const best = (worked.length ? worked : lines).reduce((a, b) => (scaled(b.hours!) > scaled(a.hours!) ? b : a));
  return { date: stub.payDate, rate: best.rate! };
}

/** A salaried check: its regular pay, time off included. */
function salaryOn(stub: PayStub): RatePoint | null {
  const cents = sumCents(stub.earnings.filter((e) => payKind(e) === "regular").map((e) => e.cents ?? 0));
  return cents > 0 ? { date: stub.payDate, rate: centsToDecimalString(cents) } : null;
}

type Run = { rate: string; from: ISODate; to: ISODate; checks: number };

function joined(runs: readonly Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const prev = out.at(-1);
    if (prev && prev.rate === r.rate) {
      prev.to = r.to;
      prev.checks += r.checks;
    } else out.push({ ...r });
  }
  return out;
}

/**
 * Rates that hold and change now and then. One check alone between two rates is the period a raise
 * began in (both rates averaged): it counts with the new one. One alone outside them (an odd check)
 * is set aside; a salaried check counts only when it repeats (a partial first or last one doesn't).
 */
export function rateRuns(points: readonly RatePoint[], unit: "hour" | "check"): Run[] {
  const runs = joined(points.map((p) => ({ rate: p.rate, from: p.date, to: p.date, checks: 1 })));
  if (runs.length < 2) return runs;
  const kept: Run[] = [];
  let began: ISODate | null = null;
  runs.forEach((run, i) => {
    const prev = kept.at(-1);
    const next = runs[i + 1];
    if (run.checks === 1) {
      if (prev && next && next.rate !== prev.rate) {
        const [lo, hi] = [scaled(prev.rate), scaled(next.rate)].sort((a, b) => a - b);
        if (scaled(run.rate) > lo && scaled(run.rate) < hi) {
          began = run.from;
          return;
        }
      }
      if ((prev && next) || unit === "check") return;
    }
    kept.push({ ...run, from: began ?? run.from, checks: run.checks + (began ? 1 : 0) });
    began = null;
  });
  return kept.length ? joined(kept) : runs.slice(-1);
}

const A_YEAR = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 } as const;

/** Checks a year by the schedule the pay dates keep, else by the usual gap between them. */
function checksPerYear(dates: readonly ISODate[]): number | null {
  const days = [...new Set(dates)].sort();
  const gaps = days.slice(1).map((d, i) => diffDays(d, days[i])).sort((a, b) => a - b);
  if (gaps.length < 3) return null;
  const schedule = paySchedule(days);
  if (schedule) return A_YEAR[schedule.frequency];
  const usual = gaps[Math.floor(gaps.length / 2)];
  if (usual >= 6 && usual <= 8) return 52;
  if (usual === 13 || usual === 14) return 26;
  if (usual >= 15 && usual <= 17) return 24;
  return usual >= 27 && usual <= 34 ? 12 : null;
}

/** Each employer's pay rate over time, the latest employer first; those whose stubs show none are left out. */
export function payRates(stubs: readonly PayStub[], today: ISODate): PayRates[] {
  return byEmployer(stubs).flatMap(({ employer, stubs: list }) => {
    const read = list.filter((s) => s.earnings.some((e) => (e.cents ?? 0) > 0 && payKind(e) === "regular"));
    const hourly = read.map(hourlyOn).filter((p) => p !== null);
    const unit = hourly.length * 2 >= read.length ? "hour" : "check";
    const points = unit === "hour" ? hourly : read.map(salaryOn).filter((p) => p !== null);
    const runs = rateRuns(points, unit);
    if (!runs.length) return [];
    const perYear = checksPerYear(read.map((s) => s.payDate));
    const latest = runs.at(-1)!.rate;
    const times = unit === "hour" ? HOURS_PER_YEAR : perYear;
    return [
      {
        employer,
        unit,
        steps: runs.map((r, i) => ({ ...r, changeBps: i ? bpsBetween(runs[i - 1].rate, r.rate) : null })),
        overallBps: runs.length > 1 ? bpsBetween(runs[0].rate, latest) : null,
        yearCents: times === null ? null : Math.round((scaled(latest) * times) / 100),
        checksPerYear: perYear,
        current: diffDays(today, list.at(-1)!.payDate) <= CURRENT_DAYS,
      },
    ];
  });
}

/* ------------------------------------------------------------------------------------------------ */
/* Bonuses                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

export interface BonusLine {
  label: string;
  employer: string;
  cents: Cents;
  /** The stubs that paid it, oldest first. */
  paid: { date: ISODate; cents: Cents }[];
  /** Part of the year's total no stub here shows being paid (the year to date counts it). */
  elsewhere: Cents;
}

export interface BonusYear {
  year: number;
  cents: Cents;
  lines: BonusLine[];
}

/** Bonuses, incentives and stipends by year, newest first. */
export function bonusYears(stubs: readonly PayStub[]): BonusYear[] {
  const years = new Map<number, BonusLine[]>();
  for (const { employer, stubs: list } of byEmployer(stubs)) {
    for (const year of new Set(list.map(yearOf))) {
      const of = list.filter((s) => yearOf(s) === year);
      const labels = new Map<string, string>();
      for (const s of of) for (const e of s.earnings) if (payKind(e) === "bonus") labels.set(e.label.toLowerCase(), e.label);
      for (const [key, label] of labels) {
        const cents = yearTotal(of.map((s) => labelOn(s, key)));
        if (cents === 0) continue;
        const paid = of.map((s) => ({ date: s.payDate, cents: labelOn(s, key).current ?? 0 })).filter((p) => p.cents !== 0);
        years.set(year, [...(years.get(year) ?? []), { label, employer, cents, paid, elsewhere: cents - sumCents(paid.map((p) => p.cents)) }]);
      }
    }
  }
  return [...years]
    .map(([year, lines]) => ({ year, cents: sumCents(lines.map((l) => l.cents)), lines: lines.sort((a, b) => b.cents - a.cents) }))
    .sort((a, b) => b.year - a.year);
}

/* ------------------------------------------------------------------------------------------------ */
/* All of it                                                                                        */
/* ------------------------------------------------------------------------------------------------ */

export interface PayHistory {
  years: PayYear[];
  rates: PayRates[];
  bonuses: BonusYear[];
  stubs: number;
  /** Stubs with pay whose earnings lines aren't here. */
  withoutLines: number;
}

const keyOf = (s: PayStub) => ({ payDate: s.payDate, net: s.figures.net.current, gross: s.figures.gross.current });

/** Each stub once: a second copy (the Paystubs page flags it) must not count twice. */
export function distinctStubs(all: readonly PayStub[]): PayStub[] {
  const stubs: PayStub[] = [];
  for (const s of all) {
    const twin = stubs.findIndex((o) => samePaystub(keyOf(o), keyOf(s)));
    if (twin < 0) stubs.push(s);
    else if (!stubs[twin].earnings.length) stubs[twin] = s;
  }
  return stubs;
}

export function payHistory(all: readonly PayStub[], today: ISODate): PayHistory {
  const stubs = distinctStubs(all);
  return {
    years: payYears(stubs, today),
    rates: payRates(stubs, today),
    bonuses: bonusYears(stubs),
    stubs: stubs.length,
    withoutLines: stubs.filter((s) => !s.earnings.length && (s.figures.gross.current ?? 0) > 0).length,
  };
}
