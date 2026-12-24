/**
 * Centralized money math. All amounts are integer minor units (cents) held in JS numbers that are
 * asserted to be safe integers; intermediate products use BigInt. Never use floats for money.
 */

export type Cents = number;

export class MoneyError extends Error {}

export function assertCents(value: number, label = "amount"): asserts value is Cents {
  if (!Number.isSafeInteger(value)) throw new MoneyError(`${label} must be an integer number of cents`);
}

export function toCents(value: number | bigint | string | null | undefined): Cents {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(value);
  assertCents(n);
  return n;
}

const DECIMAL_RE = /^([+-])?(\d*)(?:\.(\d*))?$/;

/**
 * Parse a decimal value (string or number) into a scaled BigInt with `scale` fractional digits,
 * rounding half away from zero. Numbers are converted via their shortest round-trip string, which
 * is exactly what the provider/JSON intended (e.g. 1.005 -> "1.005").
 */
export function decimalToScaled(value: string | number, scale: number): bigint {
  let s: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new MoneyError(`Invalid decimal: ${value}`);
    s = String(value);
    if (/e/i.test(s)) s = value.toFixed(Math.min(20, scale + 6));
  } else {
    s = value.trim();
  }
  const m = DECIMAL_RE.exec(s);
  if (!m || (m[2] === "" && (m[3] === undefined || m[3] === ""))) throw new MoneyError(`Invalid decimal: ${value}`);
  const negative = m[1] === "-";
  const intPart = m[2] || "0";
  const frac = m[3] ?? "";
  const kept = frac.slice(0, scale).padEnd(scale, "0");
  const nextDigit = frac.length > scale ? Number(frac[scale]) : 0;
  let scaled = BigInt(intPart) * 10n ** BigInt(scale) + BigInt(kept || "0");
  if (nextDigit >= 5) scaled += 1n;
  return negative ? -scaled : scaled;
}

/** Decimal string/number in major units -> cents (e.g. "12.345" -> 1235, -0.5 -> -50). */
export function decimalToCents(value: string | number): Cents {
  const n = Number(decimalToScaled(value, 2));
  assertCents(n);
  return n;
}

/**
 * What a person types into a box: "$1,234.56", "-12", "(45.00)", and a decimal comma where it can't be anything else ("12,5", "1.234,56",
 * "1 234,56": some phones' number keypads have no dot). Null when it isn't an amount, or could be read as another one: "2.345" (two
 * thousand to some, a little over two to others) and anything else with more than two decimals.
 */
export function parseMoneyToCents(input: string): Cents | null {
  const s = input.trim();
  const comma = /^(\(?)([-+]?)[\s$€£]*(\d{1,3}(?:([.\s'’])\d{3})(?:\4\d{3})*|\d*),(\d{1,2})[\s€£$]*(\)?)$/.exec(s);
  if (comma) return dotMoneyToCents(`${comma[1]}${comma[2]}${comma[3].replace(/\D/g, "")}.${comma[5]}${comma[6]}`);
  return /\.\d{3,}\D*$/.test(s) ? null : dotMoneyToCents(s);
}

/** An amount written with a dot, or none: "$1,234.56", "-12", "(45.00)"; more decimals are rounded. */
function dotMoneyToCents(input: string): Cents | null {
  let s = input.trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[\s$€£]/g, "");
  if (s.includes(",") && !/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(s)) return null;
  s = s.replace(/,/g, "");
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  if (!/^\d*(\.\d*)?$/.test(s) || s === "" || s === ".") return null;
  try {
    const cents = decimalToCents(s);
    return negative ? -cents : cents;
  } catch {
    return null;
  }
}

/**
 * Bank-export amounts: everything `dotMoneyToCents` accepts, plus a trailing minus ("12.34-"),
 * CR/DR suffixes (DR = money out) and, with `decimalComma`, European notation ("1.234,56").
 */
export function parseCsvAmountToCents(input: string, opts: { decimalComma?: boolean } = {}): Cents | null {
  let s = input.trim().replace(/ /g, " ");
  if (!s) return null;
  let negative = false;
  const suffix = /\s*(CR|DR)$/i.exec(s);
  if (suffix) {
    negative = suffix[1].toUpperCase() === "DR";
    s = s.slice(0, suffix.index).trim();
  }
  if (s.endsWith("-")) {
    negative = true;
    s = s.slice(0, -1).trim();
  }
  s = s.replace(/'/g, "");
  if (opts.decimalComma) {
    const plain = s.replace(/[\s$€£()+-]/g, "");
    if (plain.includes(".") && !/^\d{1,3}(?:\.\d{3})+(?:,\d*)?$/.test(plain)) return null;
    if (plain.split(",").length > 2) return null;
    s = s.replace(/\./g, "").replace(",", ".");
  }
  const cents = dotMoneyToCents(s);
  if (cents === null) return null;
  if (suffix?.[1].toUpperCase() === "CR" && (negative || cents < 0)) return null;
  return negative ? -Math.abs(cents) : cents;
}

/** cents -> plain decimal string "1234.56" / "-0.05" (for inputs & CSV). */
export function centsToDecimalString(cents: Cents): string {
  assertCents(cents);
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const s = `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}

const formatterCache = new Map<string, Intl.NumberFormat>();
function getFormatter(key: string, factory: () => Intl.NumberFormat) {
  let f = formatterCache.get(key);
  if (!f) {
    f = factory();
    formatterCache.set(key, f);
  }
  return f;
}

export interface FormatCentsOptions {
  currency?: string;
  /** "auto" (default) | "always" (+/-) | "never" | "exceptZero" */
  signDisplay?: "auto" | "always" | "never" | "exceptZero";
  compact?: boolean;
  hideCents?: boolean;
  locale?: string;
}

/**
 * Format cents for display. Converts via string (never float division) for exactness, then lets
 * Intl handle grouping/currency symbols.
 */
export function formatCents(cents: Cents, opts: FormatCentsOptions = {}): string {
  const { currency = "USD", signDisplay = "auto", compact = false, hideCents = false, locale = "en-US" } = opts;
  assertCents(cents);
  const key = `${locale}|${currency}|${signDisplay}|${compact}|${hideCents}`;
  const fmt = getFormatter(
    key,
    () =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        signDisplay,
        notation: compact ? "compact" : "standard",
        minimumFractionDigits: hideCents || compact ? 0 : 2,
        maximumFractionDigits: hideCents ? 0 : compact ? 1 : 2,
      }),
  );
  // Intl accepts decimal strings exactly (ES2023 "Intl.NumberFormat v3").
  return fmt.format(centsToDecimalString(cents) as unknown as number);
}

export function sumCents(values: Iterable<Cents>): Cents {
  let total = 0n;
  for (const v of values) {
    assertCents(v);
    total += BigInt(v);
  }
  const n = Number(total);
  assertCents(n, "sum");
  return n;
}

export const absCents = (c: Cents): Cents => Math.abs(c);
export const negateCents = (c: Cents): Cents => (c === 0 ? 0 : -c);

/** Divide with rounding half away from zero (BigInt). */
export function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new MoneyError("Division by zero");
  const neg = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let q = n / d;
  if ((n % d) * 2n >= d) q += 1n;
  return neg ? -q : q;
}

/**
 * total / divisor, rounded half away from zero to a multiple of `roundTo` cents
 * (e.g. roundTo 100 = whole dollars). Used for averages such as "3-month average".
 */
export function divideCents(total: Cents, divisor: number, roundTo = 1): Cents {
  assertCents(total);
  if (!Number.isInteger(divisor) || divisor <= 0) throw new MoneyError("divisor must be a positive integer");
  if (!Number.isInteger(roundTo) || roundTo <= 0) throw new MoneyError("roundTo must be a positive integer");
  return toCents(divRound(BigInt(total), BigInt(divisor) * BigInt(roundTo)) * BigInt(roundTo));
}

/** part / whole in basis points (1 bp = 0.01%). Returns 0 when whole is 0. */
export function percentBps(part: Cents, whole: Cents): number {
  if (whole === 0) return 0;
  return Number(divRound(BigInt(part) * 10000n, BigInt(whole)));
}

/** cents * bps / 10000, rounded. */
export function applyBps(cents: Cents, bps: number): Cents {
  assertCents(cents);
  if (!Number.isInteger(bps)) throw new MoneyError("bps must be an integer");
  return toCents(divRound(BigInt(cents) * BigInt(bps), 10000n));
}

export function formatBps(bps: number, opts: { signDisplay?: "auto" | "always" | "exceptZero"; digits?: number } = {}): string {
  const digits = opts.digits ?? 1;
  const fmt = getFormatter(
    `pct|${opts.signDisplay ?? "auto"}|${digits}`,
    () =>
      new Intl.NumberFormat("en-US", {
        style: "percent",
        signDisplay: opts.signDisplay ?? "auto",
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }),
  );
  // bps/10000 as an exact decimal string
  const neg = bps < 0;
  const abs = Math.abs(bps);
  const s = `${neg ? "-" : ""}${Math.trunc(abs / 10000)}.${String(abs % 10000).padStart(4, "0")}`;
  return fmt.format(s as unknown as number);
}

/**
 * Split `total` across integer weights using the largest-remainder method.
 * The result always sums exactly to `total` (no lost cents).
 */
export function allocateCents(total: Cents, weights: number[]): Cents[] {
  assertCents(total);
  if (weights.length === 0) return [];
  const w = weights.map((x) => BigInt(Math.max(0, Math.trunc(x))));
  const sumW = w.reduce((a, b) => a + b, 0n);
  if (sumW === 0n) throw new MoneyError("Weights must not all be zero");
  const sign = total < 0 ? -1n : 1n;
  const abs = BigInt(Math.abs(total));
  const base = w.map((wi) => (abs * wi) / sumW);
  const rema = w.map((wi, i) => ({ i, r: (abs * wi) % sumW }));
  let leftover = abs - base.reduce((a, b) => a + b, 0n);
  rema.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of rema) {
    if (leftover <= 0n) break;
    base[i] += 1n;
    leftover -= 1n;
  }
  return base.map((b) => Number(b * sign));
}

/** quantity (numeric(18,6) string) × unit price (numeric string) -> cents, exact then rounded once. */
export function quantityTimesPriceToCents(quantity: string, price: string): Cents {
  const q = decimalToScaled(quantity, 6);
  const p = decimalToScaled(price, 6);
  // q*p has 12 fractional digits; cents needs 2 -> divide by 10^10
  const n = Number(divRound(q * p, 10n ** 10n));
  assertCents(n);
  return n;
}

/** Exact unit price (numeric string, 6 dp) = market value / quantity. "0.000000" when quantity is 0. */
export function unitPriceFromValue(marketValueCents: Cents, quantity: string): string {
  const q = decimalToScaled(quantity, 6);
  if (q === 0n) return "0.000000";
  // price*1e6 = (cents/100) / (q/1e6) * 1e6 = cents * 1e10 / q
  const scaled = divRound(BigInt(marketValueCents) * 10n ** 10n, q);
  const neg = scaled < 0n;
  const abs = (neg ? -scaled : scaled).toString().padStart(7, "0");
  return `${neg ? "-" : ""}${abs.slice(0, -6)}.${abs.slice(-6)}`;
}

function scaled6ToString(scaled: bigint): string {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const s = abs.toString().padStart(7, "0");
  return `${neg ? "-" : ""}${s.slice(0, -6)}.${s.slice(-6)}`;
}

/** Normalize any decimal input to a numeric(18,6) string, e.g. "1.5" -> "1.500000". */
export function toDecimal6(value: string | number): string {
  return scaled6ToString(decimalToScaled(value, 6));
}

/** a × b as a numeric(18,6) string, exact then rounded once (e.g. an option's per-share price × 100). */
export function multiplyDecimal6(a: string | number, b: string | number): string {
  return scaled6ToString(divRound(decimalToScaled(a, 6) * decimalToScaled(b, 6), 10n ** 6n));
}

/**
 * A 3-letter currency code, upper-cased, or `fallback` for anything else. Providers sometimes put a
 * crypto unit ("SHIB", "DOGE"), a blank or a URL where a currency belongs; the column is varchar(3).
 */
export function currencyCode(value: unknown, fallback = "USD"): string {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : fallback;
}

/** Validate a split-share map sums to 100% (10000 bps). */
export function sharesAreValid(shares: Record<string, number>): boolean {
  const values = Object.values(shares);
  return values.length > 0 && values.every((v) => Number.isInteger(v) && v >= 0) && values.reduce((a, b) => a + b, 0) === 10000;
}
