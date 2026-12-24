/**
 * Paystub math (plain module: browser + server). What a year of stubs adds up to, the W-2 they
 * point to, stubs that seem to be missing, the 401(k) against the year's limit, the same stub added
 * twice, and the deposit(s) each stub's net pay became. Integer cents throughout. The W-2 figures are
 * what the stubs imply, for checking the real form against: the employer's W-2 is what gets filed.
 */
import { addDays, diffDays, type ISODate } from "@/lib/dates";
import { sumCents, type Cents } from "@/lib/money";
import { grossCountsUntaxed, type PaystubDepositLine, type PaystubFigures } from "@/lib/import/paystub";

export interface StubForMath {
  id: string;
  employer: string;
  payDate: ISODate;
  figures: PaystubFigures;
}

export interface PayrollLimits {
  /** Elective deferrals (401(k), 403(b), most 457 plans), pre-tax and Roth together. */
  deferral: Cents;
  /** The catch-up on top of it for people 50 and over by the year's end… */
  catchUp: Cents;
  /** …and for those 60 to 63, since 2025. */
  catchUp60: Cents;
  ssWageBase: Cents;
  /** HSA contributions, the employer's included, by coverage. */
  hsaSelf: Cents;
  hsaFamily: Cents;
}

/**
 * Yearly payroll limits (IRS and SSA; 2027: Notice 2026-66, Rev. Proc. 2026-24). A year not listed has
 * no known limit (nothing is claimed about it). The next year's come out in May (HSA), October (wage
 * base) and November (401(k)).
 */
export const PAYROLL_LIMITS: Readonly<Record<number, PayrollLimits>> = {
  2022: { deferral: 2_050_000, catchUp: 650_000, catchUp60: 650_000, ssWageBase: 14_700_000, hsaSelf: 365_000, hsaFamily: 730_000 },
  2023: { deferral: 2_250_000, catchUp: 750_000, catchUp60: 750_000, ssWageBase: 16_020_000, hsaSelf: 385_000, hsaFamily: 775_000 },
  2024: { deferral: 2_300_000, catchUp: 750_000, catchUp60: 750_000, ssWageBase: 16_860_000, hsaSelf: 415_000, hsaFamily: 830_000 },
  2025: { deferral: 2_350_000, catchUp: 750_000, catchUp60: 1_125_000, ssWageBase: 17_610_000, hsaSelf: 430_000, hsaFamily: 855_000 },
  2026: { deferral: 2_450_000, catchUp: 800_000, catchUp60: 1_125_000, ssWageBase: 18_450_000, hsaSelf: 440_000, hsaFamily: 875_000 },
  2027: { deferral: 2_550_000, catchUp: 850_000, catchUp60: 1_175_000, ssWageBase: 19_230_000, hsaSelf: 450_000, hsaFamily: 900_000 },
};

/** A year's limits; a year too new for the table borrows the latest one known (`year` says which). */
export function payrollLimits(year: number): (PayrollLimits & { year: number }) | null {
  if (PAYROLL_LIMITS[year]) return { ...PAYROLL_LIMITS[year], year };
  const latest = Math.max(...Object.keys(PAYROLL_LIMITS).map(Number));
  return year > latest ? { ...PAYROLL_LIMITS[latest], year: latest } : null;
}

/** Employer names as one key: "Acme Widgets, Inc." and "ACME WIDGETS INC" are the same employer. */
export function employerKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\b(inc|llc|l l c|corp|corporation|company|co|ltd|lp|llp|pllc|plc)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The name already used for the same employer, so a year's stubs stay in one group: "Riverbend" (a
 * Paperless correspondent) for "NORTHFIELD TOOLS-RIVERBEND" read off a PDF, when every word of the shorter
 * name is in the longer one. `known` newest first; a name matching two different employers is kept.
 */
export function knownEmployerName(name: string, known: readonly string[]): string {
  const key = employerKey(name);
  if (!key) return name;
  const words = key.split(" ");
  const hits = known.filter((k) => {
    const kk = employerKey(k);
    if (!kk) return false;
    if (kk === key) return true;
    const kw = kk.split(" ");
    const [small, big] = kw.length <= words.length ? [kw, new Set(words)] : [words, new Set(kw)];
    return small.some((w) => w.length >= 4) && small.every((w) => big.has(w));
  });
  return new Set(hits.map(employerKey)).size === 1 ? hits[0] : name;
}

/** What tells two stubs apart: when they were paid, and what. */
export interface StubKey {
  payDate: string | null;
  net: Cents | null;
  gross: Cents | null;
}

/**
 * The same paystub twice (an uploaded PDF and the Paperless copy, two scans): the same pay date and
 * net pay, and the same gross when both have one. The employer's name doesn't count: a PDF and
 * Paperless may name it differently.
 */
export function samePaystub(a: StubKey, b: StubKey): boolean {
  return !!a.payDate && a.payDate === b.payDate && a.net !== null && a.net === b.net && (a.gross === null || b.gross === null || a.gross === b.gross);
}

/** What a stub says besides its pay date and net pay: enough to know it again when those were read wrong. */
export interface StubPeriod {
  periodStart: string | null;
  periodEnd: string | null;
  gross: Cents | null;
  grossYtd: Cents | null;
  untaxed: Cents | null;
}

/**
 * The same paystub read differently (one reading has the wrong pay date or net pay): the same pay
 * period, gross pay and year to date. Two checks in one period can't share both, except checks for
 * reimbursements alone (no gross), which must pay the same reimbursement too (when both readings have it).
 */
export function sameStubReadAgain(a: StubPeriod, b: StubPeriod): boolean {
  if (!a.periodStart || !a.periodEnd || a.periodStart !== b.periodStart || a.periodEnd !== b.periodEnd) return false;
  if (a.gross === null || a.gross !== b.gross || a.grossYtd === null || a.grossYtd !== b.grossYtd) return false;
  return a.gross > 0 || a.untaxed === null || b.untaxed === null || a.untaxed === b.untaxed;
}

/**
 * Whether one name's stubs carry on from another's (the employer was renamed, or its payroll moved):
 * the first one's year to date is the last one's plus its own gross pay, in the same year.
 */
function carriesOn(before: readonly StubForMath[], after: readonly StubForMath[]): boolean {
  const last = before[before.length - 1];
  const first = after[0];
  const [was, now, gross] = [last.figures.gross.ytd, first.figures.gross.ytd, first.figures.gross.current];
  if (was === null || was <= 0 || now === null || gross === null) return false;
  return last.payDate <= first.payDate && last.payDate.slice(0, 4) === first.payDate.slice(0, 4) && was + gross === now;
}

/** Above this many checks on one day, their year to date alone orders them (every order is tried below it). */
const SAME_DAY_TRIED = 5;

function orders<T>(list: readonly T[]): T[][] {
  if (list.length < 2) return [[...list]];
  return list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest]));
}

/**
 * Stubs in the order they were paid. Checks of one employer on the same day (a regular and a bonus one) go in the order
 * their year to date carries on: each one's is the one before's plus its own gross pay. Where no order fits better, the
 * smaller year to date first. Whatever adds up stubs relies on the last one, so it must never depend on which was added first.
 */
export function inPayOrder<T extends StubForMath>(stubs: readonly T[]): T[] {
  const gross = (s: T) => s.figures.gross;
  const ytd = (s: T) => gross(s).ytd ?? Infinity;
  const key = (s: T) => employerKey(s.employer) || s.employer;
  const sorted = [...stubs].sort((a, b) => a.payDate.localeCompare(b.payDate) || key(a).localeCompare(key(b)) || (ytd(a) === ytd(b) ? a.id.localeCompare(b.id) : ytd(a) - ytd(b)));
  /** Each employer's year to date so far: 0 as its year starts, null once it isn't known. */
  const soFar = new Map<string, Cents | null>();
  const after = (before: Cents | null, s: T) => gross(s).ytd ?? (before === null ? null : before + (gross(s).current ?? 0));
  const out: T[] = [];
  for (let i = 0; i < sorted.length; ) {
    let end = i + 1;
    while (end < sorted.length && sorted[end].payDate === sorted[i].payDate && key(sorted[end]) === key(sorted[i])) end++;
    const day = sorted.slice(i, end);
    i = end;
    const job = `${day[0].payDate.slice(0, 4)}|${key(day[0])}`;
    const before = soFar.has(job) ? (soFar.get(job) ?? null) : 0;
    const fits = (order: readonly T[]) => {
      let n = 0;
      let run: Cents | null = before;
      for (const s of order) {
        if (run !== null && gross(s).ytd !== null && run + (gross(s).current ?? 0) === gross(s).ytd) n++;
        run = after(run, s);
      }
      return n;
    };
    let best = day;
    if (day.length > 1 && day.length <= SAME_DAY_TRIED) {
      let most = fits(day);
      for (const order of orders(day)) {
        const n = fits(order);
        if (n > most) [best, most] = [order, n];
      }
    }
    out.push(...best);
    soFar.set(job, best.reduce<Cents | null>(after, before));
  }
  return out;
}

/**
 * A figure over a year of stubs in the order they were paid: the last year to date printed, plus whatever came
 * after it. So a stub that isn't here still counts, as long as a later one prints the year to date.
 */
export function yearTotal(list: readonly { current: Cents | null; ytd: Cents | null }[]): Cents {
  let i = list.length - 1;
  while (i >= 0 && list[i].ytd === null) i--;
  return (i >= 0 ? list[i].ytd! : 0) + sumCents(list.slice(i + 1).map((x) => x.current ?? 0));
}

/** Stubs grouped by employer, each group as they were paid (oldest first); groups by their latest stub. */
export function byEmployer<T extends StubForMath>(stubs: readonly T[]): { employer: string; stubs: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const s of stubs) {
    const k = employerKey(s.employer) || s.employer;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  const lists = [...groups.values()]
    .map((list) => inPayOrder(list))
    .sort((a, b) => a[0].payDate.localeCompare(b[0].payDate));
  const jobs: T[][] = [];
  for (const list of lists) {
    const i = jobs.findIndex((job) => carriesOn(job, list));
    if (i >= 0) jobs[i] = [...jobs[i], ...list];
    else jobs.push(list);
  }
  return jobs
    .map((list) => ({ employer: list[list.length - 1].employer, stubs: list }))
    .sort((a, b) => b.stubs[b.stubs.length - 1].payDate.localeCompare(a.stubs[a.stubs.length - 1].payDate));
}

/* ------------------------------------------------------------------------------------------------ */
/* The W-2 the stubs point to                                                                       */
/* ------------------------------------------------------------------------------------------------ */

export interface ExpectedW2 {
  /** Box 1: wages less pre-tax 401(k), HSA, section 125 benefits, the employer's HSA money and any untaxed pay gross counts. */
  wages: Cents;
  /** Box 2 */
  federal: Cents;
  /**
   * Box 3 (up to the year's wage base, when known) and box 5: box 1 before the 401(k), plus the pay the
   * stub excludes from taxable wages when the Medicare withheld shows it was taxed.
   */
  socialSecurityWages: Cents;
  medicareWages: Cents;
  /** The Social Security wage base box 3 was held to, when the stubs reach it. */
  ssWageBase: Cents | null;
  /** Box 4 */
  socialSecurity: Cents;
  /** Box 6 */
  medicare: Cents;
  /** Box 12 code D (pre-tax 401(k)), AA (Roth), W (HSA: through payroll + the employer's, when on the stub), C (imputed group-term life). */
  retirement: Cents;
  roth: Cents;
  hsa: Cents;
  employerHsa: Cents;
  imputed: Cents;
  /** Box 17 */
  state: Cents;
  /** Box 19 */
  local: Cents;
  /** "ytd": from the years to date printed; "sum": this period's figures added up (no gross year to date printed). */
  basis: "ytd" | "sum";
  /** The latest stub. */
  asOf: ISODate;
}

/**
 * How far a Medicare tax withheld is from the tax on `wages` (1.45%, plus 0.9% past $200,000), in
 * ten-thousandths of a cent: integers only, for comparing two candidate wages.
 */
function medicareMiss(wages: Cents, withheld: Cents): number {
  return Math.abs(wages * 145 + Math.max(0, wages - 20_000_000) * 90 - withheld * 10_000);
}

/**
 * The W-2 a year of one employer's stubs points to. Every line on its own (`yearTotal`): its newest year to date (which also
 * counts pay before the first stub here) and what came after it, else every stub's figure added up. A stub may print the year
 * to date for some lines only.
 */
export function expectedW2(stubs: readonly StubForMath[]): ExpectedW2 | null {
  if (!stubs.length) return null;
  const sorted = inPayOrder(stubs);
  const last = sorted[sorted.length - 1];
  const basis = sorted.some((s) => s.figures.gross.ytd !== null) ? "ytd" : "sum";
  const v = (k: keyof PaystubFigures): Cents => yearTotal(sorted.map((s) => s.figures[k]));
  const section125 = v("medical") + v("dental") + v("vision") + v("benefits");
  const hsa = v("hsa");
  const employerHsa = v("employerHsa");
  const retirement = v("retirement");
  // Reimbursements paid on top of gross pay were never in it, so nothing comes off for them.
  const counted = [...sorted].reverse().reduce<boolean | null>((found, s) => found ?? grossCountsUntaxed(s.figures), null);
  const untaxed = counted === false ? 0 : v("untaxed");
  const medicare = v("medicare");
  // Pay the stub excludes from taxable wages (reimbursements…) is out of box 1. Payrolls differ on
  // Social Security and Medicare, so the Medicare withheld decides: whichever wages it fits better.
  const withUntaxed = v("gross") - employerHsa - hsa - section125;
  const ficaTaxesUntaxed =
    untaxed > 0 && medicare > 0 && medicareMiss(withUntaxed, medicare) < medicareMiss(withUntaxed - untaxed, medicare);
  const ficaWages = ficaTaxesUntaxed ? withUntaxed : withUntaxed - untaxed;
  const base = PAYROLL_LIMITS[Number(last.payDate.slice(0, 4))]?.ssWageBase ?? null;
  const capped = base !== null && ficaWages > base;
  return {
    wages: withUntaxed - untaxed - retirement,
    federal: v("federal"),
    socialSecurityWages: capped ? base : ficaWages,
    medicareWages: ficaWages,
    ssWageBase: capped ? base : null,
    socialSecurity: v("socialSecurity"),
    medicare: v("medicare"),
    retirement,
    roth: v("roth"),
    hsa,
    employerHsa,
    imputed: v("imputed"),
    state: v("state"),
    local: v("local"),
    basis,
    asOf: last.payDate,
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* The 401(k) and the year's limit                                                                  */
/* ------------------------------------------------------------------------------------------------ */

export interface RetirementStatus {
  year: number;
  /** Pre-tax + Roth deferrals this year, each its newest year to date and what came after it. */
  deferredCents: Cents;
  /** What the person's other jobs show for the year: the limit is one for them all. */
  elsewhereCents: Cents;
  /** The year's elective deferral limit, with the person's catch-up; null for a year not in the table. */
  limitCents: Cents | null;
  /** The limit is reached: nothing more comes out of pay this year. */
  maxed: boolean;
  /** The first stub with which the year reached the limit; null when none here prints a year to date, or several jobs add up to it. */
  reachedOn: ISODate | null;
  /** The latest stub takes nothing though earlier ones did (the limit, or the plan changed). */
  stopped: boolean;
}

/** The year's deferrals up to and including each stub, for one employer's stubs of one year in pay order. */
export const deferredThrough = (inOrder: readonly StubForMath[]): Cents[] =>
  inOrder.map((_, i) => sumCents((["retirement", "roth"] as const).map((k) => yearTotal(inOrder.slice(0, i + 1).map((s) => s.figures[k])))));
export const deferredNow = (s: StubForMath) => (s.figures.retirement.current ?? 0) + (s.figures.roth.current ?? 0);

/** One employer's deferrals of the year its stubs are from. */
export const deferredIn = (stubs: readonly StubForMath[]): Cents => deferredThrough(inPayOrder(stubs)).at(-1) ?? 0;

/**
 * Where the 401(k) stands against the year's limit, on one employer's stubs; null when none shows any. `person`: the limit with their
 * catch-up, and what their other employers' stubs of the year put in.
 */
export function retirementStatus(stubs: readonly StubForMath[], person?: { limitCents: Cents | null; elsewhereCents: Cents }): RetirementStatus | null {
  if (!stubs.length) return null;
  const sorted = inPayOrder(stubs);
  const last = sorted[sorted.length - 1];
  const hasYtd = sorted.some((s) => s.figures.retirement.ytd !== null || s.figures.roth.ytd !== null);
  const soFar = deferredThrough(sorted);
  const deferred = soFar[soFar.length - 1];
  if (deferred <= 0) return null;
  const year = Number(last.payDate.slice(0, 4));
  const limit = person ? person.limitCents : (PAYROLL_LIMITS[year]?.deferral ?? null);
  const elsewhere = person?.elsewhereCents ?? 0;
  const maxed = limit !== null && deferred + elsewhere >= limit;
  return {
    year,
    deferredCents: deferred,
    elsewhereCents: elsewhere,
    limitCents: limit,
    maxed,
    reachedOn: maxed && hasYtd && !elsewhere ? (sorted[soFar.findIndex((c) => c >= limit!)]?.payDate ?? null) : null,
    stopped: deferredNow(last) === 0,
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* Missing stubs                                                                                    */
/* ------------------------------------------------------------------------------------------------ */

export interface StubGap {
  /** Gross pay the year to date counts that no stub here shows. */
  grossCents: Cents;
  /** Between these pay dates (`after` null: before the first stub, since the start of the year). */
  after: ISODate | null;
  before: ISODate;
}

/**
 * Where a stub seems to be missing: a stub's year-to-date gross grew by more than its own gross (or
 * the first one starts above its own gross). Only stubs that print a year to date can tell.
 */
export function stubGaps(stubs: readonly StubForMath[]): StubGap[] {
  const sorted = inPayOrder(stubs);
  const gaps: StubGap[] = [];
  let prev: StubForMath | null = null;
  for (const s of sorted) {
    const ytd = s.figures.gross.ytd;
    const cur = s.figures.gross.current;
    if (ytd !== null && cur !== null) {
      const before = prev ? prev.figures.gross.ytd : 0;
      if (before !== null) {
        const extra = ytd - before - cur;
        if (extra > 0) gaps.push({ grossCents: extra, after: prev?.payDate ?? null, before: s.payDate });
      }
    }
    prev = s;
  }
  return gaps;
}

/* ------------------------------------------------------------------------------------------------ */
/* The deposit                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

export interface DepositCandidate {
  id: string;
  date: ISODate;
  accountId: string;
  amountCents: Cents;
  /** Digits that identify the account (its mask, a number in its name), to check a stub's "XXXX1234". */
  accountDigits?: readonly string[];
  /** Linked as a transfer: taken only for a stub line whose account number it matches. */
  isTransfer?: boolean;
}

/** One part of a stub's net pay and the deposit it became (`found` null: not in these accounts). */
export interface DepositMatch {
  amountCents: Cents;
  last4: string | null;
  found: DepositCandidate | null;
}

/** How far around the pay date a deposit may land: a few days early (direct deposit) to a few late. */
export const DEPOSIT_WINDOW = { before: 3, after: 5 } as const;

/** Whether an account with these digits is the one a stub names: null when either shows none. */
export function namesAccount(last4: string | null, accountDigits: readonly string[]): boolean | null {
  const digits = accountDigits.filter((d) => d.length >= 3);
  if (!last4 || !digits.length) return null;
  return digits.some((d) => last4.endsWith(d) || d.endsWith(last4));
}

const sameAccount = (last4: string | null, c: DepositCandidate) => namesAccount(last4, c.accountDigits ?? []);

/** A bank account and the day of its first transaction here (null: it has none). */
export interface AccountHistory {
  digits: readonly string[];
  first: ISODate | null;
}

/**
 * Whether a pay date is before the bank history here, so a missing deposit means nothing: the
 * account the stub names started later, or (no account named) every bank account did.
 */
export function beforeHistory(payDate: ISODate, last4: string | null, banks: readonly AccountHistory[]): boolean {
  const named = banks.filter((b) => namesAccount(last4, b.digits) === true);
  const pool = named.length ? named : banks;
  return pool.length > 0 && pool.every((b) => b.first === null || b.first > payDate);
}

/** Each line with a deposit of its own, for as many lines as can have one: a line moves to its next choice when another has no other. */
function pairUp<L, D>(lines: readonly L[], deposits: readonly D[], fits: (line: L, d: D) => boolean): Map<L, D> {
  const lineOf = new Map<D, L>();
  const place = (line: L, tried: Set<D>): boolean => {
    const choices = deposits.filter((d) => fits(line, d));
    for (const d of [...choices.filter((c) => !lineOf.has(c)), ...choices.filter((c) => lineOf.has(c))]) {
      if (tried.has(d)) continue;
      tried.add(d);
      const other = lineOf.get(d);
      if (other === undefined || place(other, tried)) {
        lineOf.set(d, line);
        return true;
      }
    }
    return false;
  };
  for (const line of lines) place(line, new Set());
  return new Map([...lineOf].map(([d, line]) => [line, d]));
}

/**
 * The deposit(s) a stub's net pay became. When the stub lists where the pay went (`split`), each
 * line is one deposit of exactly that amount near the pay date, in the account with those digits
 * when one has them (an account showing other digits is never it; a deposit linked as a transfer
 * only counts in the named account). Otherwise one inflow of exactly the net pay (the closest),
 * else two in different accounts that add up to it. `taken` holds deposits matched to other stubs.
 * Lines of the same amount never take a deposit another line needs: the named accounts are matched first (`pairUp`).
 */
export function matchDeposits(
  netCents: Cents | null,
  payDate: ISODate,
  split: readonly PaystubDepositLine[] | null,
  candidates: readonly DepositCandidate[],
  taken: ReadonlySet<string> = new Set(),
): DepositMatch[] {
  const from = addDays(payDate, -DEPOSIT_WINDOW.before);
  const to = addDays(payDate, DEPOSIT_WINDOW.after);
  const near = candidates
    .filter((c) => !taken.has(c.id) && c.amountCents > 0 && c.date >= from && c.date <= to)
    .sort((a, b) => Math.abs(diffDays(a.date, payDate)) - Math.abs(diffDays(b.date, payDate)) || a.id.localeCompare(b.id));

  if (split?.length) {
    const found = pairUp(split, near, (line, c) => c.amountCents === line.cents && sameAccount(line.last4, c) === true);
    const named = new Set(found.values());
    const rest = split.filter((line) => !found.has(line));
    const left = near.filter((c) => !named.has(c));
    for (const [line, c] of pairUp(rest, left, (l, d) => d.amountCents === l.cents && sameAccount(l.last4, d) === null && !d.isTransfer)) found.set(line, c);
    return split.map((line) => ({ amountCents: line.cents, last4: line.last4, found: found.get(line) ?? null }));
  }

  if (!netCents || netCents <= 0) return [];
  const plain = near.filter((c) => !c.isTransfer && c.amountCents <= netCents);
  const exact = plain.find((c) => c.amountCents === netCents);
  if (exact) return [{ amountCents: netCents, last4: null, found: exact }];
  for (let i = 0; i < plain.length; i++) {
    for (let j = i + 1; j < plain.length; j++) {
      if (plain[i].accountId !== plain[j].accountId && plain[i].amountCents + plain[j].amountCents === netCents) {
        return [plain[i], plain[j]].map((c) => ({ amountCents: c.amountCents, last4: null, found: c }));
      }
    }
  }
  return [];
}
