/**
 * Investment helpers (pure): asset-class / sector classification, exact decimal quantity math and
 * manual tax-lot aggregation. Quantities and unit prices are numeric(18,6) decimal strings.
 */
import type { SecurityType } from "@/lib/db/schema";
import { decimalToScaled, quantityTimesPriceToCents, sumCents, toDecimal6, type Cents } from "@/lib/money";

export const ASSET_CLASSES = ["US stocks", "International", "Bonds", "Real estate", "Crypto", "Cash", "Other"] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

const INTL = /\b(international|intl|ex[- ]?us|emerging|developed|world ex|europe|pacific|foreign|global ex|eafe|asia|japan|china)\b/i;
const BOND = /\b(bond|treasur|fixed income|aggregate|municipal|muni|tips|corporate|govt|government|income fund)\b/i;
const CASH = /\b(money market|cash reserves|treasury money|federal money|govt money|sweep|settlement fund)\b/i;
const REIT = /\b(reit|real estate)\b/i;

export interface ClassifyInput {
  ticker: string | null;
  name: string | null;
  securityType: SecurityType;
  /** yahoo quoteType: EQUITY, ETF, MUTUALFUND, CRYPTOCURRENCY, MONEYMARKET, … */
  quoteType?: string | null;
  /** Fund category (yahoo fundProfile.categoryName), e.g. "Foreign Large Blend". */
  category?: string | null;
}

/** Heuristic asset class from security type, quote type and fund/security names. */
export function classifyAsset(i: ClassifyInput): AssetClass {
  const qt = i.quoteType?.toUpperCase() ?? "";
  const text = `${i.name ?? ""} ${i.category ?? ""}`;
  if (i.securityType === "crypto" || qt === "CRYPTOCURRENCY" || /-USD$/i.test(i.ticker ?? "")) return "Crypto";
  if (i.securityType === "cash" || qt === "MONEYMARKET" || CASH.test(text)) return "Cash";
  if (i.securityType === "fixed_income" || BOND.test(text)) return "Bonds";
  if (REIT.test(text)) return "Real estate";
  if (INTL.test(text)) return "International";
  if (i.securityType === "option" || i.securityType === "other") return qt === "EQUITY" || qt === "ETF" ? "US stocks" : "Other";
  return "US stocks";
}

/** Sector label: equity sector, else the fund's category, else a class-based fallback. */
export function sectorLabel(assetClass: AssetClass, sector: string | null | undefined): string {
  if (sector) return sector;
  if (assetClass === "Crypto") return "Crypto";
  if (assetClass === "Cash") return "Cash";
  if (assetClass === "Bonds") return "Fixed income";
  return "Diversified funds";
}

// -------------------------------------------------------------------------------------------------
// Exact decimal (scale 6) helpers
// -------------------------------------------------------------------------------------------------

export function formatScaled6(scaled: bigint): string {
  const neg = scaled < 0n;
  const abs = (neg ? -scaled : scaled).toString().padStart(7, "0");
  return `${neg ? "-" : ""}${abs.slice(0, -6)}.${abs.slice(-6)}`;
}

export function addDecimals(values: string[]): string {
  return formatScaled6(values.reduce((s, v) => s + decimalToScaled(v, 6), 0n));
}

export function compareDecimals(a: string, b: string): number {
  const x = decimalToScaled(a, 6);
  const y = decimalToScaled(b, 6);
  return x === y ? 0 : x < y ? -1 : 1;
}

/** Day change in bps between two unit prices; null without a previous close. */
export function priceChangeBps(price: string, previousClose: string | null): number | null {
  if (!previousClose) return null;
  const p = decimalToScaled(price, 6);
  const pc = decimalToScaled(previousClose, 6);
  if (pc <= 0n) return null;
  const num = (p - pc) * 10000n;
  const neg = num < 0n;
  const abs = neg ? -num : num;
  let q = abs / pc;
  if ((abs % pc) * 2n >= pc) q += 1n; // half away from zero
  return Number(neg ? -q : q);
}

// -------------------------------------------------------------------------------------------------
// Manual tax lots (kept in holdings.metadata.lots)
// -------------------------------------------------------------------------------------------------

export interface Lot {
  id: string;
  /** Purchase date (YYYY-MM-DD). */
  date: string;
  quantity: string;
  costPerShare: string;
}

export function readLots(metadata: Record<string, unknown> | null | undefined): Lot[] {
  const raw = metadata?.lots;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (l): l is Lot =>
      !!l && typeof l === "object" && typeof (l as Lot).id === "string" && typeof (l as Lot).quantity === "string" && typeof (l as Lot).costPerShare === "string",
  );
}

/** Total quantity and cost basis of a set of lots. */
export function aggregateLots(lots: Lot[]): { quantity: string; costBasisCents: Cents } {
  return {
    quantity: addDecimals(lots.map((l) => l.quantity)),
    costBasisCents: sumCents(lots.map((l) => quantityTimesPriceToCents(l.quantity, l.costPerShare))),
  };
}

// -------------------------------------------------------------------------------------------------
// Display (exact: decimal strings go to Intl as strings, never through floats)
// -------------------------------------------------------------------------------------------------

/** "1840.550000" -> "1,840.55"; "20.000000" -> "20". */
export function formatQuantity(value: string): string {
  const scaled = decimalToScaled(value, 6);
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const int = (abs / 1_000_000n).toLocaleString("en-US");
  const frac = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

const priceFormats = new Map<string, Intl.NumberFormat>();
/** Unit price: 2 decimals at $1 and above, up to 4 below (penny stocks, fund NAVs near $1). */
export function formatUnitPrice(value: string, currency = "USD"): string {
  const small = decimalToScaled(value, 6) < 1_000_000n;
  const key = `${currency}|${small}`;
  let fmt = priceFormats.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: small ? 4 : 2 });
    priceFormats.set(key, fmt);
  }
  return fmt.format(toDecimal6(value) as Intl.StringNumericLiteral);
}
