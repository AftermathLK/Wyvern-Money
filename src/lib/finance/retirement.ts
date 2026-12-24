/**
 * Retirement (Planning → Retirement): from today's savings, a year at a time to the end of the plan.
 * Plain module (browser + server, no db).
 *
 * Projections are estimates, so the math runs in ordinary decimals (cents as floating-point numbers) and nothing it
 * works out is ever stored as money. Only what the person types is stored: amounts in integer cents, rates in basis
 * points (7% = 700).
 *
 * The year: row k (1, 2, …) is the k-th year from now, the one in which the person is `age` = today's age + k − 1.
 * Savings grow over the year at that year's return; money added or spent moves at the year's end. Typed amounts are
 * in today's dollars and rise with inflation (an amount at the end of year k is × (1 + inflation)^k), except an income
 * that doesn't (a pension without cost-of-living raises), which is paid as typed. Contributions run while age <
 * retirement age; spending from the retirement age on. Before taxes: whatever taxes take belongs in spending.
 *
 * Chance of success (`simulate`): the same years, with each year's return drawn at random around the plan's average
 * (see `yearlyReturn`) from a seeded generator, so the same seed always gives the same answer. With no ups and downs
 * every simulated market is the plain projection, to the last bit.
 */
import { z } from "zod";
import { sumCents, type Cents } from "@/lib/money";

export const RETIREMENT_PLANS_MAX = 3;
export const PLAN_NAME_MAX = 60;
export const LABEL_MAX = 60;
export const INCOMES_MAX = 6;
export const EVENTS_MAX = 20;
export const AGE_MIN = 18;
export const AGE_MAX = 110;
/** $100 million: past that a typed amount is a typo. */
export const AMOUNT_MAX = 10_000_000_000;
export const RETURN_MIN_BPS = -1000;
export const RETURN_MAX_BPS = 2000;
export const INFLATION_MAX_BPS = 1500;
/** Ups and downs (one standard deviation of a year's return) up to 50%. */
export const VOLATILITY_MAX_BPS = 5000;
/** Simulated markets per plan. */
export const SIMULATED_MARKETS = 5000;

/** Accounts whose balance can count as savings; the first two are picked when nothing says otherwise. */
export const RETIREMENT_ACCOUNT_CLASSES = ["retirement", "investment", "savings", "checking", "cash"] as const;
export const DEFAULT_ACCOUNT_CLASSES: ReadonlySet<string> = new Set(["retirement", "investment"]);
const ACCOUNT_CLASSES: ReadonlySet<string> = new Set(RETIREMENT_ACCOUNT_CLASSES);

/** Accounts a plan can start from, out of those a person sees: savings and investments, not hidden, in the household currency. */
export function retirementAccountsOf<A extends { accountClass: string; isHidden: boolean; currency: string }>(accounts: A[], currency: string): A[] {
  return accounts.filter((a) => ACCOUNT_CLASSES.has(a.accountClass) && !a.isHidden && a.currency === currency);
}

/** Savings today: the plan's accounts among those offered (what the person still sees), plus what's elsewhere. */
export function startOf(plan: { accountIds: string[]; otherCents: Cents }, accounts: { id: string; balanceCents: Cents }[]): Cents {
  const picked = new Set(plan.accountIds);
  return sumCents(accounts.filter((a) => picked.has(a.id)).map((a) => a.balanceCents)) + plan.otherCents;
}

/** Money that comes in every year from an age on: Social Security, a pension, rent. */
export interface RetirementIncome {
  label: string;
  /** A year, in today's dollars (as paid, when it doesn't rise with inflation). */
  cents: number;
  fromAge: number;
  /** Rises with inflation, as Social Security does. */
  inflates: boolean;
}

/** Money in (an inheritance, a house sold) or out (a car, a wedding) at an age, once or every year up to an age. */
export interface RetirementEvent {
  label: string;
  /** Today's dollars: positive comes in, negative goes out. */
  cents: number;
  age: number;
  /** Every year from `age` through this age; null = once. */
  untilAge: number | null;
}

export interface RetirementPlan {
  birthYear: number;
  retireAge: number;
  /** The plan runs to this age. */
  endAge: number;
  /** Accounts whose balances it starts from (only those the person can see count). */
  accountIds: string[];
  /** Savings kept nowhere the app sees. */
  otherCents: number;
  /** Put in a year until retirement, today's dollars. */
  contributionCents: number;
  /** Spent a year in retirement, today's dollars, before taxes. */
  spendingCents: number;
  /** The average return a year, before and in retirement. */
  returnBps: number;
  retiredReturnBps: number;
  /** Ups and downs: one standard deviation of a year's return around that average; 0 = steady. */
  volatilityBps: number;
  retiredVolatilityBps: number;
  inflationBps: number;
  incomes: RetirementIncome[];
  events: RetirementEvent[];
}

const cents = z.number().int().min(0).max(AMOUNT_MAX);
const age = z.number().int().min(AGE_MIN).max(AGE_MAX);
const label = z.string().trim().min(1).max(LABEL_MAX);

export const incomeSchema = z.object({ label, cents, fromAge: age, inflates: z.boolean() });
export const eventSchema = z
  .object({ label, cents: z.number().int().min(-AMOUNT_MAX).max(AMOUNT_MAX), age, untilAge: age.nullable() })
  .refine((e) => e.cents !== 0, "An event needs an amount")
  .refine((e) => e.untilAge === null || e.untilAge >= e.age, "It can't end before it starts");

export const planSchema = z
  .object({
    birthYear: z.number().int().min(1900).max(2100),
    retireAge: age,
    endAge: age,
    accountIds: z.array(z.uuid()).max(200),
    otherCents: cents,
    contributionCents: cents,
    spendingCents: cents,
    returnBps: z.number().int().min(RETURN_MIN_BPS).max(RETURN_MAX_BPS),
    retiredReturnBps: z.number().int().min(RETURN_MIN_BPS).max(RETURN_MAX_BPS),
    volatilityBps: z.number().int().min(0).max(VOLATILITY_MAX_BPS),
    retiredVolatilityBps: z.number().int().min(0).max(VOLATILITY_MAX_BPS),
    inflationBps: z.number().int().min(0).max(INFLATION_MAX_BPS),
    incomes: z.array(incomeSchema).max(INCOMES_MAX),
    events: z.array(eventSchema).max(EVENTS_MAX),
  })
  .refine((p) => p.endAge > p.retireAge, "The plan has to run past retirement");

export const DEFAULT_RATES = { returnBps: 600, retiredReturnBps: 400, volatilityBps: 1200, retiredVolatilityBps: 800, inflationBps: 250 } as const;

/** A stored plan with what later versions added (plans saved before the ups and downs get the defaults). */
export function withDefaults(plan: Omit<RetirementPlan, "volatilityBps" | "retiredVolatilityBps"> & Partial<RetirementPlan>): RetirementPlan {
  return {
    ...plan,
    volatilityBps: plan.volatilityBps ?? DEFAULT_RATES.volatilityBps,
    retiredVolatilityBps: plan.retiredVolatilityBps ?? DEFAULT_RATES.retiredVolatilityBps,
  };
}

/** Today's age as the plan counts it: the age reached this year. */
export const ageIn = (birthYear: number, year: number) => year - birthYear;

/** Why a plan can't be projected this year, or null. */
export function planProblem(p: RetirementPlan, thisYear: number): string | null {
  const now = ageIn(p.birthYear, thisYear);
  if (now < AGE_MIN || now > AGE_MAX) return `That birth year makes you ${now}.`;
  if (p.endAge <= now) return "The plan has to run past today's age.";
  if (p.endAge <= p.retireAge) return "The plan has to run past retirement.";
  return null;
}

export interface ProjectionRow {
  /** The age during this year. */
  age: number;
  year: number;
  /** All in that year's dollars. */
  start: number;
  contribution: number;
  income: number;
  /** Spending wanted this year (what savings couldn't pay is `shortfall`). */
  spending: number;
  /** Events, money in minus money out. */
  events: number;
  growth: number;
  end: number;
  /** What the year needed that savings didn't have. */
  shortfall: number;
  /** (1 + inflation)^k: a value at the end of this year ÷ it = today's dollars. */
  deflator: number;
  retired: boolean;
}

export interface Projection {
  currentAge: number;
  start: number;
  rows: ProjectionRow[];
  /** Savings on the day of retirement, in that day's dollars and in today's; null when retired already. */
  atRetirement: { nominal: number; real: number } | null;
  /** The age in the first year savings fall short; null when they last to the end. */
  runsOutAge: number | null;
  /** Savings at the end of the plan, that day's dollars and today's. */
  atEnd: { nominal: number; real: number };
}

/** The value of a typed amount at the end of year k (1-based). */
const grown = (amount: number, inflation: number, k: number) => amount * (1 + inflation) ** k;

/** What a year of the plan moves apart from growth, the same in every market. */
interface PlanYear {
  age: number;
  year: number;
  retired: boolean;
  contribution: number;
  income: number;
  events: number;
  spending: number;
  /** The plan's average return, as a fraction. */
  rate: number;
  /** How the year's return is drawn in a simulated market. */
  market: Lognormal;
  deflator: number;
}

function schedule(plan: RetirementPlan, thisYear: number): { currentAge: number; inflation: number; years: PlanYear[] } {
  const currentAge = ageIn(plan.birthYear, thisYear);
  const inflation = plan.inflationBps / 10_000;
  const years: PlanYear[] = [];
  for (let k = 1; k <= Math.max(0, plan.endAge - currentAge); k++) {
    const age = currentAge + k - 1;
    const retired = age >= plan.retireAge;
    let income = 0;
    for (const i of plan.incomes) if (age >= i.fromAge) income += i.inflates ? grown(i.cents, inflation, k) : i.cents;
    let events = 0;
    for (const e of plan.events) if (age >= e.age && age <= (e.untilAge ?? e.age)) events += grown(e.cents, inflation, k);
    years.push({
      age,
      year: thisYear + k - 1,
      retired,
      contribution: retired ? 0 : grown(plan.contributionCents, inflation, k),
      income,
      events,
      spending: retired ? grown(plan.spendingCents, inflation, k) : 0,
      rate: (retired ? plan.retiredReturnBps : plan.returnBps) / 10_000,
      market: lognormal((retired ? plan.retiredReturnBps : plan.returnBps) / 10_000, (retired ? plan.retiredVolatilityBps : plan.volatilityBps) / 10_000),
      deflator: (1 + inflation) ** k,
    });
  }
  return { currentAge, inflation, years };
}

/**
 * A year falls short when it lacks a cent. The projection counts in fractions, where a year that comes out exactly even may
 * miss zero by a billionth of one.
 */
const fallsShort = (end: number) => end <= -0.5;

/** A year's end: start + growth + money in − spending, before it is held at zero (what it lacked is the shortfall). */
function yearEnd(start: number, growth: number, y: PlanYear): number {
  return start + growth + y.contribution + y.income + y.events - y.spending;
}

/**
 * The projection. `returns` replaces the plan's return for each year (a simulated market), as fractions (0.07 = 7%);
 * a year past its end uses the plan's.
 */
export function project(plan: RetirementPlan, startCents: number, thisYear: number, returns?: readonly number[]): Projection {
  const { currentAge, inflation, years } = schedule(plan, thisYear);
  const rows: ProjectionRow[] = [];
  let balance = startCents;
  let runsOutAge: number | null = null;
  // The plan runs past retirement, so a person not retired yet always has the year they retire.
  let atRetirement: Projection["atRetirement"] = null;
  for (let k = 1; k <= years.length; k++) {
    const y = years[k - 1];
    if (y.age === plan.retireAge && currentAge < plan.retireAge) {
      atRetirement = { nominal: balance, real: balance / (1 + inflation) ** (k - 1) };
    }
    const rate = returns?.[k - 1] ?? y.rate;
    const start = balance;
    const growth = start * rate;
    let end = yearEnd(start, growth, y);
    let shortfall = 0;
    if (fallsShort(end)) {
      shortfall = -end;
      if (runsOutAge === null) runsOutAge = y.age;
    }
    end = Math.max(0, end);
    rows.push({
      age: y.age,
      year: y.year,
      start,
      contribution: y.contribution,
      income: y.income,
      spending: y.spending,
      events: y.events,
      growth,
      end,
      shortfall,
      deflator: y.deflator,
      retired: y.retired,
    });
    balance = end;
  }
  return {
    currentAge,
    start: startCents,
    rows,
    atRetirement,
    runsOutAge,
    atEnd: { nominal: balance, real: balance / (1 + inflation) ** rows.length },
  };
}

const lasts = (p: Projection) => p.runsOutAge === null;

/**
 * The most a year it could spend in retirement (today's dollars, whole dollars, rounded down) and still last to the
 * end of the plan; null when even spending nothing falls short.
 */
export function lastingSpending(plan: RetirementPlan, startCents: number, thisYear: number): number | null {
  const at = (spendingCents: number) => project({ ...plan, spendingCents }, startCents, thisYear);
  if (!lasts(at(0))) return null;
  let lo = 0;
  let hi = 100_000; // $1,000
  while (lasts(at(hi))) {
    lo = hi;
    hi *= 2;
    if (hi > AMOUNT_MAX * 1000) return lo;
  }
  // lo lasts, hi doesn't: narrow it to a dollar.
  while (hi - lo > 100) {
    const mid = Math.floor((lo + hi) / 200) * 100;
    if (mid <= lo) break;
    if (lasts(at(mid))) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The earliest age to retire at (from today's) whose savings last with the plan's spending; null when none does. */
export function earliestRetirement(plan: RetirementPlan, startCents: number, thisYear: number): number | null {
  const now = ageIn(plan.birthYear, thisYear);
  for (let a = Math.max(now, AGE_MIN); a < plan.endAge; a++) {
    if (lasts(project({ ...plan, retireAge: a }, startCents, thisYear))) return a;
  }
  return null;
}

/* ------------------------------------------------------------------------------------------------ */
/* Chance of success                                                                                 */
/* ------------------------------------------------------------------------------------------------ */

/** A seeded generator of numbers in [0, 1) (mulberry32): the same seed, the same numbers, in every browser. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Market `m`'s own seed: a hash of the run's seed and the market's number (murmur3's finalizer). */
function marketSeed(seed: number, m: number): number {
  let h = (Math.imul(seed >>> 0, 0x9e3779b1) + m) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Standard normal numbers (mean 0, standard deviation 1), two from each pair of uniform ones (Box–Muller). */
export function normals(random: () => number): () => number {
  let spare = NaN;
  return () => {
    if (!Number.isNaN(spare)) {
      const z = spare;
      spare = NaN;
      return z;
    }
    const r = Math.sqrt(-2 * Math.log(1 - random())); // 1 - random() is in (0, 1]: never log(0)
    const angle = 2 * Math.PI * random();
    spare = r * Math.sin(angle);
    return r * Math.cos(angle);
  };
}

/** A year's return as a lognormal draw: 1 + return = exp(mu + s·z). */
interface Lognormal {
  rate: number;
  volatility: number;
  mu: number;
  s: number;
}

function lognormal(rate: number, volatility: number): Lognormal {
  const s2 = volatility === 0 ? 0 : Math.log(1 + (volatility * volatility) / ((1 + rate) * (1 + rate)));
  return { rate, volatility, mu: Math.log(1 + rate) - s2 / 2, s: Math.sqrt(s2) };
}

const drawReturn = (d: Lognormal, z: number) => (d.volatility === 0 ? d.rate : Math.exp(d.mu + d.s * z) - 1);

/**
 * One year's return from a standard normal `z`: 1 + return is lognormal with mean 1 + `rate` and standard deviation
 * `volatility`, so the typed return is the average year and a year never loses more than everything. With no ups and
 * downs it is `rate` itself.
 */
export function yearlyReturn(rate: number, volatility: number, z: number): number {
  return drawReturn(lognormal(rate, volatility), z);
}

/** The p-th percentile (0–1) of sorted values, between neighbours as a spreadsheet's PERCENTILE.INC does. */
export function percentile(sorted: ArrayLike<number>, p: number): number {
  if (!sorted.length) return NaN;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

export const BANDS = [0.1, 0.25, 0.5, 0.75, 0.9] as const;

export interface SimulatedYear {
  age: number;
  year: number;
  deflator: number;
  /** Savings at the end of the year, in that year's dollars: the 10th, 25th, 50th, 75th and 90th percentile market. */
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface Simulation {
  markets: number;
  seed: number;
  /** The share of markets (0–1) in which savings last to the end of the plan. */
  lastsShare: number;
  /** The age by which savings have fallen short in 1 market in 10; null when fewer than that fall short. */
  shortByAgeOneInTen: number | null;
  /** How many markets have fallen short by that age (0 when none is given). */
  shortByThen: number;
  /** One row per year of the plan, like the projection's. */
  years: SimulatedYear[];
}

/**
 * The plan in `markets` simulated markets: each year's return drawn with `yearlyReturn`, independently. Market m has
 * its own generator (from `seed` and m) that gives calendar year thisYear + k its k-th draw whatever the plan, so plans
 * run with the same seed meet the same markets and differ only by what they assume. The arithmetic is the projection's
 * (`yearEnd`): with no ups and downs every market is it.
 */
export function simulate(plan: RetirementPlan, startCents: number, thisYear: number, seed: number, markets = SIMULATED_MARKETS): Simulation {
  const { years } = schedule(plan, thisYear);
  const n = years.length;
  const ends = new Float64Array(markets * n);
  const shortAt = new Float64Array(markets);
  let lasting = 0;
  for (let m = 0; m < markets; m++) {
    const z = normals(seededRandom(marketSeed(seed, m)));
    let balance = startCents;
    let short = Infinity;
    for (let k = 0; k < n; k++) {
      const y = years[k];
      // Drawn every year, steady ones included, so year k is the same draw in every plan.
      const rate = drawReturn(y.market, z());
      let end = yearEnd(balance, balance * rate, y);
      if (short === Infinity && fallsShort(end)) short = y.age;
      end = Math.max(0, end);
      ends[k * markets + m] = end;
      balance = end;
    }
    shortAt[m] = short;
    if (short === Infinity) lasting++;
  }
  const rows: SimulatedYear[] = years.map((y, k) => {
    const col = ends.subarray(k * markets, (k + 1) * markets).sort();
    const [p10, p25, p50, p75, p90] = BANDS.map((p) => percentile(col, p));
    return { age: y.age, year: y.year, deflator: y.deflator, p10, p25, p50, p75, p90 };
  });
  shortAt.sort();
  const tenth = shortAt[Math.ceil(markets / 10) - 1];
  let shortByThen = 0;
  if (Number.isFinite(tenth)) while (shortByThen < markets && shortAt[shortByThen] <= tenth) shortByThen++;
  return {
    markets,
    seed,
    lastsShare: markets ? lasting / markets : 0,
    shortByAgeOneInTen: markets && Number.isFinite(tenth) ? tenth : null,
    shortByThen,
    years: rows,
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* Typed rates                                                                                       */
/* ------------------------------------------------------------------------------------------------ */

/** "7" → 700, "6.5%" → 650, "-1.25" → -125; null when it isn't a rate with at most two decimals. */
export function parseRateBps(text: string): number | null {
  const m = text.trim().replace(/\s*%$/, "").match(/^(-)?(\d{1,3})(?:\.(\d{0,2}))?$/);
  if (!m) return null;
  const bps = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return m[1] ? -bps || 0 : bps;
}

/** 700 → "7", 650 → "6.5", -125 → "-1.25". */
export function rateText(bps: number): string {
  const sign = bps < 0 ? "-" : "";
  const abs = Math.abs(bps);
  const frac = String(abs % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return `${sign}${Math.trunc(abs / 100)}${frac ? `.${frac}` : ""}`;
}
