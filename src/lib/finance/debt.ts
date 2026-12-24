import { z } from "zod";
import { addMonths, isISOMonth, type ISOMonth } from "@/lib/dates";
import type { AccountClass } from "@/lib/db/schema";
import { applyBps, divRound, sumCents, type Cents } from "@/lib/money";

/**
 * Debt payoff math (plain module: browser + server, so the planner recalculates as you type).
 *
 * A debt's terms are typed by a person (no provider here reports rates) and kept in
 * `accounts.metadata.debt` of a card or loan account. Interest is charged monthly at APR / 12 on the
 * balance owed, rounded to the cent, then the month's payment is applied: how lenders amortize
 * installment loans, and close to a card's daily interest on an average balance.
 *
 * Rates travel as integer thousandths of a percent ("milli"): 6.875% = 6875, so no rate is ever a float.
 */

export const DEBT_KINDS = ["card", "mortgage", "heloc", "auto", "student", "personal", "other"] as const;
export type DebtKind = (typeof DEBT_KINDS)[number];

export const DEBT_KIND_LABELS: Record<DebtKind, string> = {
  card: "Credit card",
  mortgage: "Mortgage",
  heloc: "Home equity line (HELOC)",
  auto: "Auto loan",
  student: "Student loan",
  personal: "Personal loan",
  other: "Other debt",
};

/** Accounts that can carry debt details. */
export const DEBT_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>(["credit_card", "loan", "other_liability"]);

/** 100% a year. */
export const APR_MAX_MILLI = 100_000;
/** Plans stop at 50 years: a debt not paid off by then is reported as never paid off. */
export const MAX_MONTHS = 600;
/** A debt whose balance grows past this many times its starting balance stops being simulated. */
const RUNAWAY_FACTOR = 10;
/**
 * A remainder of at most 1% of the payment left after a payment is folded into that payment, as lenders
 * do with the cents a rounded scheduled payment leaves behind (else a 30-year loan ends in month 361).
 */
const FINAL_REMAINDER_BPS = 100;

export const debtInfoSchema = z.object({
  kind: z.enum(DEBT_KINDS),
  aprMilli: z.number().int().min(0).max(APR_MAX_MILLI),
  /** The minimum (card) or scheduled payment (loan; a mortgage's principal and interest only). */
  paymentCents: z.number().int().min(0).max(100_000_000_000),
  /** Mortgage: taxes and insurance collected with the payment. Shown, never reduces the balance. */
  escrowCents: z.number().int().min(0).max(100_000_000_000).nullish(),
  /** Card: an intro rate, charged through `introThrough` (the last month at that rate). */
  introAprMilli: z.number().int().min(0).max(APR_MAX_MILLI).nullish(),
  introThrough: z
    .string()
    .refine((v) => isISOMonth(v), "Pick a month")
    .nullish(),
  /** Card paid in full every month: no interest, left out of payoff plans. */
  paidInFull: z.boolean().nullish(),
  updatedAt: z.string().nullish(),
});

export type DebtInfo = z.infer<typeof debtInfoSchema>;

/** An account's debt details, or null when none were entered (or they no longer parse). */
export function debtOf(metadata: unknown): DebtInfo | null {
  const raw = (metadata as { debt?: unknown } | null | undefined)?.debt;
  const parsed = debtInfoSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * The kind an account starts with in the details dialog: from the feed's subtype, else from the
 * account's name (many feeds send no subtype, but name the loan "HELOC …" or "Auto Loan").
 */
export function defaultDebtKind(accountClass: AccountClass, subtype: string | null, name?: string | null): DebtKind {
  if (accountClass === "credit_card") return "card";
  return kindFromText(subtype, false) ?? kindFromText(name, true) ?? "other";
}

function kindFromText(text: string | null | undefined, isName: boolean): DebtKind | null {
  const s = (text ?? "").toLowerCase();
  if (!s) return null;
  // A home equity line is revolving and variable-rate: its own kind, in payoff plans like a card.
  if (s.includes("home equity") || /\bheloc\b/.test(s) || s.includes("line of credit")) return "heloc";
  if (s.includes("mortgage")) return "mortgage";
  if (/\bauto\b/.test(s) || s.includes("vehicle")) return "auto";
  if (s.includes("student")) return "student";
  // In a name, "personal" alone more often means whose it is than what it is.
  if (isName ? s.includes("personal loan") : s.includes("personal")) return "personal";
  return null;
}

/** Installment loans: a fixed payment that pays them off on schedule. */
export function isInstallment(kind: DebtKind): boolean {
  return kind === "mortgage" || kind === "auto" || kind === "student" || kind === "personal";
}

/** "6.875", "24.99%", " 0 " → thousandths of a percent; null for anything else (at most 3 decimals, 0–100). */
export function parseApr(input: string): number | null {
  const m = input.trim().replace(/\s*%$/, "").match(/^(\d{1,3})(?:\.(\d{0,3}))?$/);
  if (!m) return null;
  const milli = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return milli <= APR_MAX_MILLI ? milli : null;
}

/** 6875 → "6.875%", 24990 → "24.99%", 5000 → "5%". */
export function formatApr(milli: number): string {
  const frac = String(milli % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return `${Math.trunc(milli / 1000)}${frac ? `.${frac}` : ""}%`;
}

/** The text a rate field starts with: formatApr without the % sign. */
export function aprInputText(milli: number): string {
  return formatApr(milli).slice(0, -1);
}

/** One month's interest on a balance owed, rounded half away from zero to the cent. */
export function monthlyInterest(balanceCents: Cents, aprMilli: number): Cents {
  if (balanceCents <= 0 || aprMilli <= 0) return 0;
  return Number(divRound(BigInt(balanceCents) * BigInt(aprMilli), 1_200_000n));
}

/** "1 year 3 months", "8 months", "now". */
export function formatMonths(months: number): string {
  if (months <= 0) return "now";
  const y = Math.floor(months / 12);
  const m = months % 12;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return [y && part(y, "year"), m && part(m, "month")].filter(Boolean).join(" ");
}

export interface PlanDebt {
  id: string;
  /** What is owed now, positive. */
  balanceCents: Cents;
  aprMilli: number;
  paymentCents: Cents;
  introAprMilli?: number | null;
  introThrough?: ISOMonth | null;
}

export type Strategy = "avalanche" | "snowball";

/** The rate charged for a month: the intro rate through its last month, else the APR. */
export function rateFor(debt: PlanDebt, month: ISOMonth): number {
  return debt.introAprMilli != null && debt.introThrough && month <= debt.introThrough ? debt.introAprMilli : debt.aprMilli;
}

/** Whether the payment beats this month's interest at the regular rate (else the balance never falls). */
export function paymentCoversInterest(debt: PlanDebt): boolean {
  return debt.paymentCents > monthlyInterest(debt.balanceCents, debt.aprMilli);
}

/**
 * Where extra money goes first. Avalanche: the highest APR (the regular one, not an intro rate),
 * then the smaller balance. Snowball: the smallest balance, then the higher APR. Ties by id.
 */
export function payoffOrder(debts: PlanDebt[], strategy: Strategy): string[] {
  const byId = (a: PlanDebt, b: PlanDebt) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [...debts]
    .sort((a, b) =>
      strategy === "avalanche"
        ? b.aprMilli - a.aprMilli || a.balanceCents - b.balanceCents || byId(a, b)
        : a.balanceCents - b.balanceCents || b.aprMilli - a.aprMilli || byId(a, b),
    )
    .map((d) => d.id);
}

export interface DebtMonth {
  interestCents: Cents;
  paidCents: Cents;
  /** Owed after this month's payment. */
  balanceCents: Cents;
}

export interface PlanMonth {
  month: ISOMonth;
  /** Owed after this month's payments, all debts. */
  owedCents: Cents;
  interestCents: Cents;
  paidCents: Cents;
  /** One per debt, in the order the debts were given. */
  debts: DebtMonth[];
}

export interface DebtOutcome {
  id: string;
  /** The month of the last payment; null when not paid off within the plan. */
  payoffMonth: ISOMonth | null;
  /** Payments it takes (1 = paid off with the first one). */
  months: number | null;
  interestCents: Cents;
  paidCents: Cents;
}

export interface PlanResult {
  startOwedCents: Cents;
  months: PlanMonth[];
  /** In the order the debts were given. */
  debts: DebtOutcome[];
  /** The month the last debt is paid off; null when one never is. */
  debtFreeMonth: ISOMonth | null;
  totalInterestCents: Cents;
  totalPaidCents: Cents;
  /** Debt ids in the order extra money goes to them (empty for minimums only). */
  order: string[];
}

/** A one-time payment in a given month. */
export interface PlanLump {
  month: ISOMonth;
  cents: Cents;
  /** Straight to this debt (what it doesn't need goes on into the order); null = into the order. */
  debtId: string | null;
}

export interface PlanOptions {
  /**
   * Where extra money goes, first to last. Freed-up payments roll over: the monthly budget stays the
   * sum of every debt's payment plus the extra. null = minimums only: each debt gets its own payment
   * until it's gone and nothing more (no extra, no one-time payments, no rollover).
   */
  order: string[] | null;
  extraCents?: Cents;
  /** Paid with the first month's payments, into the order. */
  lumpCents?: Cents;
  /**
   * One-time payments in later months (one before the first month is made with it). One for a debt that
   * isn't in the plan is left out.
   */
  lumps?: readonly PlanLump[];
}

/**
 * Month by month from `firstMonth` (the first payment): interest is charged on each balance, each
 * debt gets its payment (or what's left of it), then whatever the budget has left goes to the debts
 * in `order`. Runs until everything is paid or MAX_MONTHS; a debt that runs away (grows past 10× its
 * start) stops there and counts as never paid off.
 */
export function simulatePlan(debts: PlanDebt[], opts: PlanOptions, firstMonth: ISOMonth, maxMonths = MAX_MONTHS): PlanResult {
  const n = debts.length;
  const bal = debts.map((d) => Math.max(0, d.balanceCents));
  const start = [...bal];
  const runaway = new Array<boolean>(n).fill(false);
  const outcome: DebtOutcome[] = debts.map((d, i) => ({
    id: d.id,
    payoffMonth: null,
    months: bal[i] === 0 ? 0 : null,
    interestCents: 0,
    paidCents: 0,
  }));
  const rollover = opts.order !== null;
  const order = rollover ? opts.order!.map((id) => debts.findIndex((d) => d.id === id)).filter((i) => i >= 0) : [];
  const budget = rollover ? sumCents(debts.map((d) => d.paymentCents)) + Math.max(0, opts.extraCents ?? 0) : 0;
  const lump = rollover ? Math.max(0, opts.lumpCents ?? 0) : 0;
  const lumps = new Map<ISOMonth, { index: number | null; cents: Cents }[]>();
  for (const l of rollover ? (opts.lumps ?? []) : []) {
    const index = l.debtId === null ? null : debts.findIndex((d) => d.id === l.debtId);
    if (index === -1 || l.cents <= 0) continue;
    const month = l.month < firstMonth ? firstMonth : l.month;
    lumps.set(month, [...(lumps.get(month) ?? []), { index, cents: l.cents }]);
  }
  const open = (i: number) => bal[i] > 0 && !runaway[i];
  const months: PlanMonth[] = [];

  for (let k = 0; k < maxMonths && bal.some((_, i) => open(i)); k++) {
    const month = addMonths(firstMonth, k);
    const rows: DebtMonth[] = debts.map(() => ({ interestCents: 0, paidCents: 0, balanceCents: 0 }));
    const pay = (i: number, cents: Cents) => {
      const amount = Math.min(cents, bal[i]);
      bal[i] -= amount;
      rows[i].paidCents += amount;
      return amount;
    };

    for (let i = 0; i < n; i++) {
      if (!open(i)) continue;
      const interest = monthlyInterest(bal[i], rateFor(debts[i], month));
      bal[i] += interest;
      rows[i].interestCents = interest;
    }
    let pool = budget + (k === 0 ? lump : 0);
    for (let i = 0; i < n; i++) {
      if (!open(i)) continue;
      const paid = pay(i, debts[i].paymentCents);
      if (rollover) pool -= paid;
    }
    for (const l of lumps.get(month) ?? []) pool += l.index !== null && open(l.index) ? l.cents - pay(l.index, l.cents) : l.cents;
    for (const i of order) {
      if (pool <= 0) break;
      if (open(i)) pool -= pay(i, pool);
    }
    for (let i = 0; i < n; i++) {
      if (rows[i].paidCents > 0 && bal[i] > 0 && bal[i] <= applyBps(debts[i].paymentCents, FINAL_REMAINDER_BPS)) pay(i, bal[i]);
      if (bal[i] > RUNAWAY_FACTOR * Math.max(start[i], debts[i].paymentCents, 100)) runaway[i] = true;
      const o = outcome[i];
      o.interestCents += rows[i].interestCents;
      o.paidCents += rows[i].paidCents;
      if (bal[i] === 0 && o.months === null) {
        o.payoffMonth = month;
        o.months = k + 1;
      }
      rows[i].balanceCents = bal[i];
    }
    months.push({
      month,
      owedCents: sumCents(bal),
      interestCents: sumCents(rows.map((r) => r.interestCents)),
      paidCents: sumCents(rows.map((r) => r.paidCents)),
      debts: rows,
    });
  }

  const allPaid = outcome.every((o) => o.months !== null);
  return {
    startOwedCents: sumCents(start),
    months,
    debts: outcome,
    debtFreeMonth: allPaid ? (months.at(-1)?.month ?? null) : null,
    totalInterestCents: sumCents(outcome.map((o) => o.interestCents)),
    totalPaidCents: sumCents(outcome.map((o) => o.paidCents)),
    order: order.map((i) => debts[i].id),
  };
}

export interface PlanComparison {
  minimums: PlanResult;
  avalanche: PlanResult;
  snowball: PlanResult;
}

/** Minimums only (the baseline), avalanche and snowball, with the same extra and one-time payments. */
export function comparePlans(debts: PlanDebt[], extraCents: Cents, lumpCents: Cents, firstMonth: ISOMonth, lumps: readonly PlanLump[] = []): PlanComparison {
  return {
    minimums: simulatePlan(debts, { order: null }, firstMonth),
    avalanche: simulatePlan(debts, { order: payoffOrder(debts, "avalanche"), extraCents, lumpCents, lumps }, firstMonth),
    snowball: simulatePlan(debts, { order: payoffOrder(debts, "snowball"), extraCents, lumpCents, lumps }, firstMonth),
  };
}

export interface AmortizationYear {
  year: number;
  paidCents: Cents;
  interestCents: Cents;
  /** Paid minus interest: what came off the balance. */
  principalCents: Cents;
  endBalanceCents: Cents;
}

/** One debt's months of a plan added up per calendar year. */
export function amortizationByYear(result: PlanResult, index = 0): AmortizationYear[] {
  const years = new Map<number, AmortizationYear>();
  for (const m of result.months) {
    const row = m.debts[index];
    const year = Number(m.month.slice(0, 4));
    const y = years.get(year) ?? { year, paidCents: 0, interestCents: 0, principalCents: 0, endBalanceCents: 0 };
    y.paidCents += row.paidCents;
    y.interestCents += row.interestCents;
    y.principalCents += row.paidCents - row.interestCents;
    y.endBalanceCents = row.balanceCents;
    years.set(year, y);
  }
  return [...years.values()];
}
