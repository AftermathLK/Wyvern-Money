/**
 * Multi-user Demo Mode seed: a two-partner household (Alex = owner, Jordan = admin) with shared
 * accounts (joint checking, high-yield savings, mortgage, joint brokerage, home, car) and private
 * personal accounts (each partner's credit card + retirement/brokerage), 12 months of transactions,
 * daily balance & holding snapshots, family + personal categories, budgets, rules, merchant memory,
 * recurring bills, and a mix of categorized / uncategorized / pending rows.
 *
 * Deterministic for a given "today" (seeded PRNG). Safe to run from tsx, the bundled Docker
 * script, or instrumentation (SEED_DEMO_ON_EMPTY). Must not import server-only modules.
 */
import { randomUUID } from "node:crypto";
import { count, inArray, sql } from "drizzle-orm";
import { hashPassword } from "@/lib/auth/password";
import { encryptJson } from "@/lib/crypto";
import { db, type Tx } from "@/lib/db";
import {
  accountBalanceSnapshots,
  accountMembers,
  accounts,
  budgetAllocations,
  categories,
  connections,
  expectedRefunds,
  contributionSettings,
  goalAccounts,
  goals,
  holdings,
  holdingSnapshots,
  households,
  merchantMemory,
  notificationPreferences,
  notifications,
  paystubs,
  plannedBonuses,
  reconciliations,
  recurringSeries,
  retirementPlans,
  investmentTargets,
  rules,
  securityDividends,
  securityPriceHistory,
  securityPrices,
  syncLogs,
  transactions,
  users,
  type AccessLevel,
  type AccountClass,
  type ProviderId,
  type RecurringFrequency,
  type SecurityType,
} from "@/lib/db/schema";
import { addDays, addMonths, monthStart, todayISO } from "@/lib/dates";
import { BENCHMARK_SYMBOLS } from "@/lib/finance/benchmarks";
import { createDefaultCategories } from "@/lib/finance/default-categories";
import { BENCHMARK_HISTORY_DAYS, HISTORY_DAYS } from "@/lib/market/history";
import { normalizeMerchant } from "@/lib/finance/merchant";
import { detectTransfers } from "@/lib/finance/transfers";
import { asActor } from "@/lib/db/actor";
import { defaultPeriod } from "@/lib/finance/reconcile";
import { applyBps, quantityTimesPriceToCents, toDecimal6 } from "@/lib/money";

import { DEMO_PASSWORD, DEMO_USERS } from "./constants";

export { DEMO_PASSWORD, DEMO_USERS };
const DEMO_TZ = "America/Los_Angeles";

// ---- deterministic PRNG -------------------------------------------------------------------------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261203);
const randInt = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
const chance = (p: number) => rng() < p;

// ---- types --------------------------------------------------------------------------------------
type Who = "alex" | "jordan";
interface AccountSpec {
  key: string;
  owner: Who;
  connection: string;
  name: string;
  institution: string;
  mask?: string;
  cls: AccountClass;
  subtype?: string;
  visibility: "personal" | "shared";
  /** Other partner's access when shared. */
  partnerAccess?: Exclude<AccessLevel, "owner">;
  /** Starting balance one year ago (cash-flow accounts). */
  startCents?: number;
}
interface Event {
  account: string;
  date: string;
  amount: number;
  description: string;
  category?: string | null;
  pending?: boolean;
  needsReview?: boolean;
  by?: "user" | "rule" | "memory" | "none";
  split?: Record<Who, number>;
}
interface HoldingSpec {
  account: string;
  ticker: string;
  name: string;
  type: SecurityType;
  qty: string;
  price: string;
  /** Price 12 months ago as a fraction of today's (basis points, e.g. 8600 = 86%). */
  startBps: number;
  costBasisBps: number;
}

/** Cached quote metadata for demo tickers (seeded into security_prices so Investments works offline). */
/** `expensePpm`: a fund's yearly cost in ppm (0.03% = 300), as Yahoo's profile gives it; FSPSX has none, so the demo shows one to type. */
const DEMO_QUOTES: Record<string, { quoteType: string; assetClass: string; sector: string | null; dayBps: number; expensePpm: number | null }> = {
  VTI: { quoteType: "ETF", assetClass: "US stocks", sector: "Large Blend", dayBps: 42, expensePpm: 300 },
  VXUS: { quoteType: "ETF", assetClass: "International", sector: "Foreign Large Blend", dayBps: -18, expensePpm: 500 },
  BND: { quoteType: "ETF", assetClass: "Bonds", sector: "Intermediate Core Bond", dayBps: 5, expensePpm: 300 },
  FXAIX: { quoteType: "MUTUALFUND", assetClass: "US stocks", sector: "Large Blend", dayBps: 39, expensePpm: 150 },
  FSPSX: { quoteType: "MUTUALFUND", assetClass: "International", sector: "Foreign Large Blend", dayBps: -22, expensePpm: null },
  FXNAX: { quoteType: "MUTUALFUND", assetClass: "Bonds", sector: "Intermediate Core Bond", dayBps: 3, expensePpm: 250 },
  VOO: { quoteType: "ETF", assetClass: "US stocks", sector: "Large Blend", dayBps: 41, expensePpm: 300 },
  QQQ: { quoteType: "ETF", assetClass: "US stocks", sector: "Large Growth", dayBps: 88, expensePpm: 2_000 },
  VMFXX: { quoteType: "MONEYMARKET", assetClass: "Cash", sector: null, dayBps: 0, expensePpm: null },
  AAPL: { quoteType: "EQUITY", assetClass: "US stocks", sector: "Technology", dayBps: -64, expensePpm: null },
  MSFT: { quoteType: "EQUITY", assetClass: "US stocks", sector: "Technology", dayBps: 112, expensePpm: null },
  "BTC-USD": { quoteType: "CRYPTOCURRENCY", assetClass: "Crypto", sector: null, dayBps: 236, expensePpm: null },
  NVDA: { quoteType: "EQUITY", assetClass: "US stocks", sector: "Technology", dayBps: 175, expensePpm: null },
  SCHD: { quoteType: "ETF", assetClass: "US stocks", sector: "Large Value", dayBps: -9, expensePpm: 600 },
};

const CONNECTIONS: { key: string; owner: Who; provider: ProviderId; name: string; institution: string }[] = [
  { key: "joint-bank", owner: "alex", provider: "demo", name: "Golden Gate Bank (Joint)", institution: "Golden Gate Bank" },
  { key: "alex-card", owner: "alex", provider: "demo", name: "Summit Card Services", institution: "Summit Card" },
  { key: "alex-401k", owner: "alex", provider: "demo", name: "Fidelity NetBenefits", institution: "Fidelity" },
  { key: "jordan-cu", owner: "jordan", provider: "demo", name: "Bayview Credit Union", institution: "Bayview CU" },
  { key: "jordan-broker", owner: "jordan", provider: "demo", name: "Vanguard", institution: "Vanguard" },
  { key: "alex-manual", owner: "alex", provider: "manual", name: "Manual accounts", institution: "Manual" },
  { key: "jordan-manual", owner: "jordan", provider: "manual", name: "Manual accounts", institution: "Manual" },
];

const ACCOUNTS: AccountSpec[] = [
  { key: "joint-checking", owner: "alex", connection: "joint-bank", name: "Joint Checking", institution: "Golden Gate Bank", mask: "4410", cls: "checking", visibility: "shared", partnerAccess: "editor", startCents: 640_000 },
  { key: "hys", owner: "alex", connection: "joint-bank", name: "High-Yield Savings", institution: "Golden Gate Bank", mask: "8823", cls: "savings", visibility: "shared", partnerAccess: "editor", startCents: 2_150_000 },
  { key: "mortgage", owner: "alex", connection: "joint-bank", name: "Home Mortgage", institution: "Golden Gate Bank", mask: "0091", cls: "loan", subtype: "mortgage", visibility: "shared", partnerAccess: "viewer", startCents: -33_150_000 },
  { key: "joint-brokerage", owner: "alex", connection: "joint-bank", name: "Joint Brokerage", institution: "Golden Gate Investing", mask: "7731", cls: "investment", visibility: "shared", partnerAccess: "editor" },
  { key: "alex-card", owner: "alex", connection: "alex-card", name: "Summit Sapphire Card", institution: "Summit Card", mask: "1188", cls: "credit_card", visibility: "personal", startCents: -142_000 },
  { key: "alex-401k", owner: "alex", connection: "alex-401k", name: "Alex 401(k)", institution: "Fidelity", mask: "3020", cls: "retirement", subtype: "401k", visibility: "personal" },
  { key: "jordan-card", owner: "jordan", connection: "jordan-cu", name: "Bayview Rewards Visa", institution: "Bayview CU", mask: "5521", cls: "credit_card", visibility: "personal", startCents: -86_000 },
  { key: "jordan-roth", owner: "jordan", connection: "jordan-broker", name: "Jordan Roth IRA", institution: "Vanguard", mask: "6604", cls: "retirement", subtype: "roth", visibility: "personal" },
  { key: "jordan-brokerage", owner: "jordan", connection: "jordan-broker", name: "Jordan Individual Brokerage", institution: "Vanguard", mask: "6611", cls: "investment", visibility: "personal" },
  { key: "home", owner: "alex", connection: "alex-manual", name: "Primary Residence", institution: "Manual", cls: "real_estate", visibility: "shared", partnerAccess: "editor" },
  { key: "car", owner: "alex", connection: "alex-manual", name: "2022 Toyota RAV4", institution: "Manual", cls: "vehicle", visibility: "shared", partnerAccess: "editor" },
  { key: "jordan-cash", owner: "jordan", connection: "jordan-manual", name: "Cash Wallet", institution: "Manual", cls: "cash", visibility: "personal", startCents: 18_000 },
  { key: "alex-manual-invest", owner: "alex", connection: "alex-manual", name: "Alex Side Portfolio", institution: "Manual", cls: "investment", visibility: "personal" },
];

/**
 * How money added to a holdings account was invested (bps of each purchase), so its history holds
 * fewer shares before each purchase. Without it the value would ignore the money that went in.
 */
const DEMO_BUYS: Record<string, { weights: Record<string, number>; monthly?: { day: string; cents: number } }> = {
  // Its contributions and dividends (the account's own transactions) are reinvested.
  "joint-brokerage": { weights: { VTI: 6000, VXUS: 3000, BND: 1000 } },
  // Payroll contributions: a 401(k) feed has no transactions for them, only more shares.
  "alex-401k": { weights: { FXAIX: 7000, FSPSX: 2000, FXNAX: 1000 }, monthly: { day: "15", cents: 90_000 } },
};

const HOLDINGS: HoldingSpec[] = [
  { account: "joint-brokerage", ticker: "VTI", name: "Vanguard Total Stock Market ETF", type: "etf", qty: "212.5", price: "318.42", startBps: 8600, costBasisBps: 7800 },
  { account: "joint-brokerage", ticker: "VXUS", name: "Vanguard Total International Stock ETF", type: "etf", qty: "260", price: "68.15", startBps: 9100, costBasisBps: 9000 },
  { account: "joint-brokerage", ticker: "BND", name: "Vanguard Total Bond Market ETF", type: "etf", qty: "180", price: "74.06", startBps: 9800, costBasisBps: 10100 },
  { account: "alex-401k", ticker: "FXAIX", name: "Fidelity 500 Index Fund", type: "mutual_fund", qty: "455.218", price: "221.37", startBps: 8500, costBasisBps: 7200 },
  { account: "alex-401k", ticker: "FSPSX", name: "Fidelity International Index Fund", type: "mutual_fund", qty: "610.442", price: "54.18", startBps: 9000, costBasisBps: 8800 },
  { account: "alex-401k", ticker: "FXNAX", name: "Fidelity US Bond Index Fund", type: "mutual_fund", qty: "820.13", price: "10.62", startBps: 9900, costBasisBps: 10300 },
  { account: "jordan-roth", ticker: "VOO", name: "Vanguard S&P 500 ETF", type: "etf", qty: "88.75", price: "552.9", startBps: 8550, costBasisBps: 7600 },
  { account: "jordan-roth", ticker: "QQQ", name: "Invesco QQQ Trust", type: "etf", qty: "24", price: "512.33", startBps: 8200, costBasisBps: 7100 },
  { account: "jordan-roth", ticker: "VMFXX", name: "Vanguard Federal Money Market", type: "cash", qty: "1840.55", price: "1", startBps: 10000, costBasisBps: 10000 },
  { account: "jordan-brokerage", ticker: "AAPL", name: "Apple Inc.", type: "equity", qty: "32", price: "241.18", startBps: 8800, costBasisBps: 7400 },
  { account: "jordan-brokerage", ticker: "MSFT", name: "Microsoft Corp.", type: "equity", qty: "15", price: "468.5", startBps: 9300, costBasisBps: 8100 },
  { account: "jordan-brokerage", ticker: "BTC-USD", name: "Bitcoin", type: "crypto", qty: "0.0425", price: "97250.12", startBps: 6900, costBasisBps: 6200 },
  // Manual account: entered as tax lots (holdings.metadata.lots), priced from cached quotes.
  { account: "alex-manual-invest", ticker: "NVDA", name: "NVIDIA Corp.", type: "equity", qty: "20", price: "181.4", startBps: 7200, costBasisBps: 5800 },
  { account: "alex-manual-invest", ticker: "SCHD", name: "Schwab US Dividend Equity ETF", type: "etf", qty: "120", price: "27.85", startBps: 9400, costBasisBps: 9300 },
];

// ---- event generation ---------------------------------------------------------------------------
function generateEvents(start: string, today: string): Event[] {
  const ev: Event[] = [];
  const add = (e: Event) => {
    if (e.date >= start && e.date <= today) ev.push(e);
  };
  const days: string[] = [];
  for (let d = start; d <= today; d = addDays(d, 1)) days.push(d);
  const months = Array.from(new Set(days.map((d) => d.slice(0, 7))));
  const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

  // Paychecks into joint checking: Alex bi-weekly (Fri), Jordan semi-monthly (15th / last day).
  const firstFriday = days.find((d) => dow(d) === 5)!;
  for (let d = firstFriday; d <= today; d = addDays(d, 14)) {
    add({ account: "joint-checking", date: d, amount: 295_000, description: "ACME ROBOTICS PAYROLL PPD ID 9182736450", category: "Income/Paychecks", by: "rule" });
  }
  for (const m of months) {
    add({ account: "joint-checking", date: `${m}-15`, amount: 235_000, description: "NORTHWIND HEALTH DIRECT DEP", category: "Income/Paychecks", by: "rule" });
    const last = addDays(monthStart(addMonths(m, 1)), -1);
    add({ account: "joint-checking", date: last, amount: 235_000, description: "NORTHWIND HEALTH DIRECT DEP", category: "Income/Paychecks", by: "rule" });
  }

  // Monthly bills & transfers.
  for (const m of months) {
    add({ account: "joint-checking", date: `${m}-01`, amount: -245_000, description: "GOLDEN GATE BANK MORTGAGE PMT 0091", category: null });
    add({ account: "mortgage", date: `${m}-01`, amount: 245_000, description: "PAYMENT RECEIVED - THANK YOU", category: null });
    add({ account: "mortgage", date: `${m}-02`, amount: -134_800 + randInt(-900, 900), description: "INTEREST CHARGE", category: "Fixed Bills/Mortgage & Rent", by: "user" });
    add({ account: "joint-checking", date: `${m}-05`, amount: -115_000, description: "BRIGHT HORIZONS CHILDCARE ACH", category: "Fixed Bills/Childcare & Education", by: "memory" });
    add({ account: "joint-checking", date: `${m}-08`, amount: -8_999, description: "COMCAST XFINITY 800-266-2278 CA", category: "Fixed Bills/Internet & Phone", by: "memory" });
    add({ account: "joint-checking", date: `${m}-11`, amount: -13_512, description: "VERIZON WIRELESS PAYMENTS", category: "Fixed Bills/Internet & Phone", by: "memory" });
    add({ account: "joint-checking", date: `${m}-14`, amount: -21_200, description: "STATE FARM INSURANCE AUTO/HOME", category: "Fixed Bills/Insurance", by: "user" });
    add({ account: "joint-checking", date: `${m}-18`, amount: -randInt(13_800, 26_500), description: "PGANDE WEB ONLINE PAYMENT", category: "Fixed Bills/Utilities", by: "memory" });
    add({ account: "joint-checking", date: `${m}-03`, amount: -150_000, description: "ONLINE TRANSFER TO SAVINGS XXXXXX8823", category: null });
    add({ account: "hys", date: `${m}-03`, amount: 150_000, description: "ONLINE TRANSFER FROM CHECKING XXXXXX4410", category: null });
    add({ account: "joint-checking", date: `${m}-06`, amount: -75_000, description: "GGB INVESTING TRANSFER 7731", category: null });
    add({ account: "joint-brokerage", date: `${m}-06`, amount: 75_000, description: "CONTRIBUTION FROM CHECKING", category: null });
    add({ account: "joint-checking", date: `${m}-21`, amount: -4_200, description: "PLANET FITNESS CLUB FEES", category: "Fixed Bills/Subscriptions", by: "memory" });
    // Quarterly dividends.
    if (["03", "06", "09", "12"].includes(m.slice(5))) {
      add({ account: "joint-brokerage", date: `${m}-24`, amount: randInt(28_000, 41_000), description: "DIVIDEND RECEIVED VTI VXUS BND", category: "Income/Interest & Dividends", by: "rule" });
    }
  }

  // Groceries & household (joint debit card): ~2 trips/week.
  const grocers = [
    { d: "TRADER JOE'S #552 BERKELEY CA", min: 4_500, max: 16_500 },
    { d: "SAFEWAY #1711 ALBANY CA", min: 3_200, max: 14_000 },
    { d: "COSTCO WHSE #0144 RICHMOND CA", min: 12_000, max: 34_000 },
    { d: "BERKELEY BOWL WEST BERKELEY CA", min: 2_800, max: 9_000 },
  ];
  for (const d of days) {
    if (chance(0.29)) {
      const g = pick(grocers);
      const isCostco = g.d.startsWith("COSTCO");
      add({
        account: "joint-checking",
        date: d,
        amount: -randInt(g.min, g.max),
        description: `POS DEBIT ${g.d}`,
        category: "Variable Spending/Groceries",
        by: "memory",
        split: isCostco ? { alex: 5000, jordan: 5000 } : undefined,
      });
    }
    if (chance(0.05)) add({ account: "joint-checking", date: d, amount: -randInt(2_500, 22_000), description: "THE HOME DEPOT #0628 EMERYVILLE CA", category: "Variable Spending/Household & Home", by: "memory" });
    if (chance(0.025)) add({ account: "joint-checking", date: d, amount: -randInt(4_000, 18_000), description: "BANFIELD PET HOSPITAL 0412", category: "Variable Spending/Pets", by: "user" });
    if (chance(0.02)) add({ account: "joint-checking", date: d, amount: -randInt(2_000, 12_000), description: `VENMO *${pick(["S PATEL", "M GARCIA", "K NGUYEN"])} PAYMENT`, category: null, needsReview: true, by: "none" });
    if (chance(0.015)) add({ account: "joint-checking", date: d, amount: -randInt(2_000, 6_000), description: "ATM WITHDRAWAL 1200 SOLANO AVE ALBANY CA", category: null, needsReview: true, by: "none" });
  }

  // Alex's personal card.
  for (const d of days) {
    if (chance(0.35)) add({ account: "alex-card", date: d, amount: -randInt(450, 1_350), description: "SQ *BLUE BOTTLE COFFEE 4421 OAKLAND CA", category: "Variable Spending/Dining Out", by: "memory" });
    if (chance(0.12)) add({ account: "alex-card", date: d, amount: -randInt(1_150, 3_800), description: "CHIPOTLE 1932 ALBANY CA", category: "Variable Spending/Dining Out", by: "memory" });
    if (chance(0.1)) add({ account: "alex-card", date: d, amount: -randInt(3_800, 7_200), description: "SHELL OIL 57444012 EMERYVILLE CA", category: "Variable Spending/Gas & Transport", by: "memory" });
    if (chance(0.09)) add({ account: "alex-card", date: d, amount: -randInt(1_299, 8_999), description: `AMAZON.COM*${randInt(100000, 999999)}RT AMZN.COM/BILL WA`, category: "Variable Spending/Shopping", by: "memory" });
    if (chance(0.035)) add({ account: "alex-card", date: d, amount: -randInt(999, 5_999), description: "STEAMGAMES.COM 4259522985 WA", category: "personal:alex/Hobbies", by: "rule" });
    if (chance(0.02)) add({ account: "alex-card", date: d, amount: -randInt(4_500, 16_000), description: "REI #0127 BERKELEY CA", category: null, needsReview: true, by: "none" });
  }
  // Jordan's personal card.
  for (const d of days) {
    if (chance(0.13)) add({ account: "jordan-card", date: d, amount: -randInt(1_800, 9_500), description: "TARGET T-2766 RICHMOND CA", category: "Variable Spending/Shopping", by: "memory" });
    if (chance(0.06)) add({ account: "jordan-card", date: d, amount: -randInt(2_400, 7_800), description: "SEPHORA #0412 EMERYVILLE CA", category: "personal:jordan/Personal Care", by: "user" });
    if (chance(0.07)) add({ account: "jordan-card", date: d, amount: -randInt(900, 3_400), description: "LYFT *RIDE TUE 8PM", category: "Variable Spending/Gas & Transport", by: "memory" });
    if (chance(0.05)) add({ account: "jordan-card", date: d, amount: -randInt(2_200, 9_800), description: "WHOLEFDS BRK 10233 BERKELEY CA", category: "Variable Spending/Groceries", by: "memory" });
    if (chance(0.04)) add({ account: "jordan-card", date: d, amount: -randInt(2_500, 6_500), description: "CORE POWER YOGA OAKLAND CA", category: "personal:jordan/Hobbies", by: "user" });
    if (chance(0.025)) add({ account: "jordan-card", date: d, amount: -randInt(1_500, 6_000), description: "ETSY.COM - HANDMADEGOODS NY", category: null, needsReview: true, by: "none" });
    if (chance(0.03)) add({ account: "jordan-card", date: d, amount: -randInt(3_500, 12_000), description: "NOPA RESTAURANT SAN FRANCISCO CA", category: "Variable Spending/Dining Out", by: "memory" });
  }
  for (const [i, m] of months.entries()) {
    // Netflix went up four months ago; the tracked bill still has the old price (the audit offers to update it).
    const netflix = i >= months.length - 4 ? -1_699 : -1_549;
    add({ account: "alex-card", date: `${m}-09`, amount: netflix, description: "NETFLIX.COM 866-579-7172 CA", category: "Fixed Bills/Subscriptions", by: "memory" });
    // Hulu paid twice: on the joint account and on Alex's card.
    add({ account: "joint-checking", date: `${m}-04`, amount: -1_899, description: "HULU 877-8244858 CA", category: "Fixed Bills/Subscriptions", by: "memory" });
    add({ account: "alex-card", date: `${m}-26`, amount: -1_899, description: "HULU 877-8244858 CA", category: "Fixed Bills/Subscriptions", by: "memory" });
    add({ account: "jordan-card", date: `${m}-12`, amount: -1_699, description: "SPOTIFY USA 877-778-1161 NY", category: "Fixed Bills/Subscriptions", by: "memory" });
    add({ account: "alex-card", date: `${m}-17`, amount: -299, description: "APPLE.COM/BILL 866-712-7753 CA", category: "Fixed Bills/Subscriptions", by: "memory" });
  }
  // A yearly Disney+ plan on Alex's card, renewing in ten days (tracked below).
  add({ account: "alex-card", date: addDays(today, 10 - 365), amount: -13_999, description: "DISNEY PLUS 888-905-7888 CA", category: "Fixed Bills/Subscriptions", by: "memory" });
  // Jordan's cash wallet.
  for (const d of days) {
    if (chance(0.05)) add({ account: "jordan-cash", date: d, amount: -randInt(400, 2_500), description: "Farmers market", category: "Variable Spending/Groceries", by: "user" });
  }
  for (const m of months.slice(1)) add({ account: "jordan-cash", date: `${m}-02`, amount: 10_000, description: "Cash top-up", category: null, by: "none" });

  // Card payments: pay the previous month's purchases on the 20th from joint checking.
  for (const card of ["alex-card", "jordan-card"] as const) {
    for (let i = 1; i < months.length; i++) {
      const prev = months[i - 1];
      const spent = ev.filter((e) => e.account === card && e.date.startsWith(prev) && e.amount < 0).reduce((a, e) => a - e.amount, 0);
      if (spent <= 0) continue;
      const date = `${months[i]}-20`;
      const label = card === "alex-card" ? "SUMMIT CARD AUTOPAY 1188" : "BAYVIEW CU VISA PAYMENT 5521";
      add({ account: "joint-checking", date, amount: -spent, description: label, category: null });
      add({ account: card, date, amount: spent, description: "PAYMENT - THANK YOU", category: null });
    }
  }

  // HYS interest (0.36%/month on the running balance), computed forward.
  let hys = ACCOUNTS.find((a) => a.key === "hys")!.startCents!;
  for (const m of months) {
    const lastDay = addDays(monthStart(addMonths(m, 1)), -1);
    for (const e of ev) if (e.account === "hys" && e.date.startsWith(m)) hys += e.amount;
    if (lastDay <= today) {
      const interest = applyBps(hys, 36);
      hys += interest;
      add({ account: "hys", date: lastDay, amount: interest, description: "INTEREST PAYMENT", category: "Income/Interest & Dividends", by: "rule" });
    }
  }

  // Fees and interest (fixed amounts, no random draws, so everything above stays as it was): a maintenance fee and
  // its reversal, an out-of-network ATM fee, interest and a foreign fee on Alex's card, a late fee on Jordan's.
  const back = (k: number) => months[months.length - 1 - k];
  if (months.length > 5) {
    add({ account: "joint-checking", date: `${back(2)}-28`, amount: -1_200, description: "MONTHLY MAINTENANCE FEE", category: "Variable Spending/Fees & Charges", by: "memory" });
    add({ account: "joint-checking", date: `${back(1)}-28`, amount: -1_200, description: "MONTHLY MAINTENANCE FEE", category: "Variable Spending/Fees & Charges", by: "memory" });
    add({ account: "joint-checking", date: `${back(1)}-29`, amount: 1_200, description: "MAINTENANCE FEE REVERSAL", category: "Variable Spending/Fees & Charges", by: "memory" });
    add({ account: "joint-checking", date: `${back(1)}-10`, amount: -350, description: "NON-NETWORK ATM FEE", category: "Variable Spending/Fees & Charges", by: "memory" });
    add({ account: "alex-card", date: `${back(3)}-23`, amount: -1_842, description: "INTEREST CHARGE ON PURCHASES", category: "Variable Spending/Fees & Charges", by: "memory" });
    add({ account: "alex-card", date: `${back(2)}-23`, amount: -2_317, description: "INTEREST CHARGE ON PURCHASES", category: "Variable Spending/Fees & Charges", by: "memory" });
    add({ account: "alex-card", date: `${back(1)}-07`, amount: -387, description: "FOREIGN TRANSACTION FEE", category: "Variable Spending/Fees & Charges", by: "memory" });
    add({ account: "jordan-card", date: `${back(4)}-16`, amount: -2_900, description: "LATE PAYMENT FEE", category: "Variable Spending/Fees & Charges", by: "memory" });
  }

  // Returns (their expected refunds are added after the rows): one back and confirmed, one whose deposit may be it,
  // one late on the joint account.
  add({ account: "jordan-card", date: addDays(today, -40), amount: -6_450, description: "NORDSTROM #0427 WALNUT CREEK CA", category: "Variable Spending/Shopping", by: "memory" });
  add({ account: "jordan-card", date: addDays(today, -31), amount: 6_450, description: "NORDSTROM #0427 RETURN", category: "Variable Spending/Shopping", by: "memory" });
  add({ account: "alex-card", date: addDays(today, -12), amount: -8_995, description: "ZAPPOS.COM 800-927-7671 NV", category: "Variable Spending/Shopping", by: "memory" });
  add({ account: "alex-card", date: addDays(today, -3), amount: 8_995, description: "ZAPPOS.COM RETURN 800-927-7671", category: "Variable Spending/Shopping", by: "memory" });
  add({ account: "joint-checking", date: addDays(today, -50), amount: -38_400, description: "UNITED AIRLINES 0162345678901 TX", category: "Variable Spending/Travel", by: "memory" });

  // A few pending rows in the last two days.
  for (const e of ev) if (e.date >= addDays(today, -1) && (e.account === "alex-card" || e.account === "jordan-card")) e.pending = true;
  return ev.sort((a, b) => (a.date === b.date ? a.account.localeCompare(b.account) : a.date.localeCompare(b.date)));
}

// ---- main ---------------------------------------------------------------------------------------
export interface SeedResult {
  householdId: string;
  users: { email: string; password: string; role: string }[];
  transactions: number;
  accounts: number;
  snapshots: number;
}

export async function demoAlreadySeeded(): Promise<boolean> {
  const [{ n }] = await db.select({ n: count() }).from(users);
  return n > 0;
}

export async function resetDatabase() {
  await db.execute(
    sql`truncate table households, system_settings, login_attempts, security_prices, security_price_history, security_dividends restart identity cascade`,
  );
}

export async function seedDemo(opts: { reset?: boolean; log?: (msg: string) => void } = {}): Promise<SeedResult> {
  const log = opts.log ?? (() => {});
  if (opts.reset) {
    log("Resetting database (truncate all data)...");
    await resetDatabase();
  } else if (await demoAlreadySeeded()) {
    throw new Error("Database already has users. Re-run with --reset to wipe it and seed Demo Mode.");
  }
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const today = todayISO(DEMO_TZ);
  const start = addDays(today, -365);

  return db.transaction(async (tx) => {
    const [household] = await tx
      .insert(households)
      .values({ name: "Rivera–Chen Household (Demo)", timezone: DEMO_TZ, baseCurrency: "USD", isDemo: true })
      .returning();
    const [alex] = await tx
      .insert(users)
      .values({ householdId: household.id, ...DEMO_USERS.alex, role: "owner", passwordHash, avatarColor: "violet", passwordChangedAt: new Date() })
      .returning();
    const [jordan] = await tx
      .insert(users)
      .values({ householdId: household.id, ...DEMO_USERS.jordan, role: "admin", passwordHash, avatarColor: "emerald", passwordChangedAt: new Date() })
      .returning();
    const uid: Record<Who, string> = { alex: alex.id, jordan: jordan.id };
    await tx.execute(sql`update households set default_split = ${JSON.stringify({ [alex.id]: 5500, [jordan.id]: 4500 })}::jsonb where id = ${household.id}`);
    await tx.insert(notificationPreferences).values([
      { userId: alex.id, timezone: DEMO_TZ },
      { userId: jordan.id, timezone: DEMO_TZ, digestFrequency: "monthly" },
    ]);
    log("Household + users created");

    const catMap = await createDefaultCategories(tx, household.id, [
      { id: alex.id, displayName: "Alex" },
      { id: jordan.id, displayName: "Jordan" },
    ]);
    const categoryId = (key: string | null | undefined): string | null => {
      if (!key) return null;
      if (key.startsWith("personal:")) {
        const [, rest] = key.split(":");
        const [who, name] = rest.split("/");
        return catMap.get(`personal:${uid[who as Who]}/${name}`) ?? null;
      }
      return catMap.get(key) ?? null;
    };

    // Connections
    const connIds = new Map<string, string>();
    for (const c of CONNECTIONS) {
      const id = randomUUID();
      connIds.set(c.key, id);
      await tx.insert(connections).values({
        id,
        householdId: household.id,
        userId: uid[c.owner],
        provider: c.provider,
        displayName: c.name,
        institutionName: c.institution,
        institutionId: c.provider === "demo" ? `demo_${c.key}` : null,
        environment: c.provider === "demo" ? "demo" : null,
        encryptedCredentials: c.provider === "demo" ? encryptJson({ seed: c.key }, `connection:${id}`) : null,
        status: "active",
        lastSyncedAt: new Date(),
        lastSuccessAt: new Date(),
        metadata: { demo: true },
      });
    }

    // Accounts + members
    const events = generateEvents(start, today);
    const acctIds = new Map<string, string>();
    const finalBalance = new Map<string, number>();
    for (const [i, a] of ACCOUNTS.entries()) {
      let balance = 0;
      if (a.startCents !== undefined) {
        balance = a.startCents + events.filter((e) => e.account === a.key).reduce((s, e) => s + e.amount, 0);
      } else if (a.cls === "real_estate") balance = 68_500_000;
      else if (a.cls === "vehicle") balance = 2_450_000;
      else balance = HOLDINGS.filter((h) => h.account === a.key).reduce((s, h) => s + quantityTimesPriceToCents(toDecimal6(h.qty), toDecimal6(h.price)), 0);
      finalBalance.set(a.key, balance);
      const [row] = await tx
        .insert(accounts)
        .values({
          householdId: household.id,
          connectionId: connIds.get(a.connection)!,
          provider: CONNECTIONS.find((c) => c.key === a.connection)!.provider,
          externalId: `demo-${a.key}`,
          createdByUserId: uid[a.owner],
          name: a.name,
          institutionName: a.institution,
          mask: a.mask ?? null,
          accountClass: a.cls,
          subtype: a.subtype ?? null,
          currentBalanceCents: balance,
          creditLimitCents: a.cls === "credit_card" ? 1_500_000 : null,
          balanceUpdatedAt: new Date(),
          visibility: a.visibility,
          sortOrder: i,
        })
        .returning({ id: accounts.id });
      acctIds.set(a.key, row.id);
      const partner: Who = a.owner === "alex" ? "jordan" : "alex";
      await tx.insert(accountMembers).values([
        { accountId: row.id, userId: uid[a.owner], accessLevel: "owner" },
        ...(a.visibility === "shared" ? [{ accountId: row.id, userId: uid[partner], accessLevel: a.partnerAccess ?? "viewer" }] : []),
      ]);
    }
    log(`Accounts created (${ACCOUNTS.length})`);

    // Transactions
    const txRows: (typeof transactions.$inferInsert)[] = events.map((e, n) => {
      const { key, display } = normalizeMerchant(e.description);
      const cat = categoryId(e.category);
      return {
        householdId: household.id,
        accountId: acctIds.get(e.account)!,
        externalId: `seed:${e.account}:${n}`,
        date: e.date,
        amountCents: e.amount,
        rawDescription: e.description,
        payee: display,
        merchantKey: key,
        categoryId: cat,
        status: e.pending ? "pending" : e.date < addDays(today, -45) ? "reconciled" : "posted",
        needsReview: e.needsReview ?? (!cat && !/(TRANSFER|PAYMENT|PMT|AUTOPAY|CONTRIBUTION|TOP-UP)/i.test(e.description)),
        categorizedBy: cat ? (e.by ?? "user") : "none",
        householdSplit: e.split ? { [uid.alex]: e.split.alex, [uid.jordan]: e.split.jordan } : null,
        rawPayload: { demo: true },
      };
    });
    for (let i = 0; i < txRows.length; i += 500) await tx.insert(transactions).values(txRows.slice(i, i + 500));
    log(`Transactions inserted (${txRows.length})`);
    await seedRefundsAndCards(tx, household.id, uid, acctIds, txRows, today);

    // Holdings (+ cached quotes, fetched "now" so nothing calls Yahoo until someone refreshes)
    const quotedAt = new Date();
    for (const h of HOLDINGS) {
      const qty = toDecimal6(h.qty);
      const price = toDecimal6(h.price);
      const mv = quantityTimesPriceToCents(qty, price);
      const manual = CONNECTIONS.find((c) => c.key === ACCOUNTS.find((a) => a.key === h.account)!.connection)!.provider === "manual";
      const costPerShare = scalePrice(price, h.costBasisBps);
      const lots = manual
        ? [{ id: randomUUID(), date: addDays(start, 45), quantity: qty, costPerShare }]
        : null;
      await tx.insert(holdings).values({
        accountId: acctIds.get(h.account)!,
        securityKey: h.ticker,
        ticker: h.ticker,
        name: h.name,
        securityType: h.type,
        quantity: qty,
        price,
        marketValueCents: mv,
        costBasisCents: manual ? quantityTimesPriceToCents(qty, costPerShare) : applyBps(mv, h.costBasisBps),
        priceAsOf: new Date(quotedAt.getTime() - 60_000),
        isManual: manual,
        metadata: lots ? { lots } : null,
      });
    }
    await tx.insert(securityPrices).values(
      [...new Set(HOLDINGS.map((h) => h.ticker))].map((ticker) => {
        const h = HOLDINGS.find((x) => x.ticker === ticker)!;
        const meta = DEMO_QUOTES[ticker];
        const price = toDecimal6(h.price);
        return {
          ticker,
          name: h.name,
          currency: "USD",
          price,
          previousClose: meta.dayBps ? scalePrice(price, Math.round(100_000_000 / (10000 + meta.dayBps))) : price,
          dayChangeBps: meta.dayBps,
          assetClass: meta.assetClass,
          sector: meta.sector,
          exchange: "Demo",
          fetchedAt: quotedAt,
          raw: {
            quoteType: meta.quoteType,
            category: meta.sector,
            expensePpm: meta.expensePpm,
            profileFetchedAt: quotedAt.toISOString(),
            demo: true,
            // Every symbol's history counts as fetched in full, dividends included, so a quote job doesn't replace the demo's year at once.
            historyStart: addDays(today, -(BENCHMARK_SYMBOLS.includes(ticker) ? BENCHMARK_HISTORY_DAYS : HISTORY_DAYS)),
          },
          // The seed writes a year of closes below.
          historyThrough: today,
          historyFetchedAt: quotedAt,
        };
      }),
    );

    // Daily snapshots (balances + holdings) for 366 days.
    const days: string[] = [];
    for (let d = start; d <= today; d = addDays(d, 1)) days.push(d);
    const snapRows: (typeof accountBalanceSnapshots.$inferInsert)[] = [];
    const holdRows: (typeof holdingSnapshots.$inferInsert)[] = [];
    // price paths: geometric-ish random walk pinned at both ends
    const pricePath = new Map<string, number[]>(); // per-day price multiplier in bps of today's price
    for (const h of HOLDINGS) {
      const path: number[] = [];
      let noise = 0;
      for (let i = 0; i < days.length; i++) {
        const t = i / (days.length - 1);
        noise = noise * 0.97 + (rng() - 0.5) * 220;
        const endTaper = Math.min(1, (days.length - 1 - i) / 20);
        path.push(Math.round(h.startBps + (10000 - h.startBps) * t + noise * endTaper));
      }
      path[path.length - 1] = 10000;
      pricePath.set(h.ticker, path);
    }
    for (const a of ACCOUNTS) {
      const id = acctIds.get(a.key)!;
      const daily = new Map<string, number>();
      for (const e of events) if (e.account === a.key) daily.set(e.date, (daily.get(e.date) ?? 0) + e.amount);
      let running = a.startCents ?? 0;
      const accountHoldings = HOLDINGS.filter((h) => h.account === a.key);
      // Money that went in bought shares that day, so earlier days held fewer: today's quantity minus
      // every purchase after the day (in 6-dp units).
      const buys = DEMO_BUYS[a.key];
      const boughtAfter = new Map<string, bigint[]>();
      if (buys) {
        const purchases = [...daily.entries()].filter(([, cents]) => cents > 0);
        if (buys.monthly) for (let m = addMonths(today.slice(0, 7), -11); m <= today.slice(0, 7); m = addMonths(m, 1)) purchases.push([`${m}-${buys.monthly.day}`, buys.monthly.cents]);
        for (const h of accountHoldings) {
          const shares = new Map<string, bigint>();
          for (const [date, cents] of purchases) {
            const i = days.indexOf(date);
            if (i < 0) continue;
            const part = applyBps(cents, buys.weights[h.ticker] ?? 0);
            const price6 = BigInt(scalePrice(toDecimal6(h.price), pricePath.get(h.ticker)![i]).replace(".", ""));
            shares.set(date, (shares.get(date) ?? 0n) + (BigInt(part) * 10_000_000_000n + price6 / 2n) / price6);
          }
          const after: bigint[] = new Array(days.length).fill(0n);
          for (let i = days.length - 2; i >= 0; i--) after[i] = after[i + 1] + (shares.get(days[i + 1]) ?? 0n);
          boughtAfter.set(h.ticker, after);
        }
      }
      days.forEach((d, i) => {
        let bal: number;
        if (a.startCents !== undefined) {
          running += daily.get(d) ?? 0;
          bal = running;
        } else if (a.cls === "real_estate") {
          bal = 65_500_000 + Math.round((3_000_000 * i) / (days.length - 1));
        } else if (a.cls === "vehicle") {
          bal = 2_890_000 - Math.round((440_000 * i) / (days.length - 1));
        } else {
          bal = 0;
          for (const h of accountHoldings) {
            const price = scalePrice(toDecimal6(h.price), pricePath.get(h.ticker)![i]);
            const qty6 = BigInt(toDecimal6(h.qty).replace(".", "")) - (boughtAfter.get(h.ticker)?.[i] ?? 0n);
            const quantity = `${qty6 / 1_000_000n}.${String(qty6 % 1_000_000n).padStart(6, "0")}`;
            const mv = quantityTimesPriceToCents(quantity, price);
            bal += mv;
            holdRows.push({
              accountId: id,
              securityKey: h.ticker,
              snapshotDate: d,
              ticker: h.ticker,
              quantity,
              price,
              marketValueCents: mv,
            });
          }
        }
        snapRows.push({ accountId: id, snapshotDate: d, balanceCents: bal, source: "seed" });
      });
      // Make today's snapshot match the account's current balance exactly.
      const lastSnap = snapRows[snapRows.length - 1];
      lastSnap.balanceCents = finalBalance.get(a.key)!;
    }
    for (let i = 0; i < snapRows.length; i += 1000) await tx.insert(accountBalanceSnapshots).values(snapRows.slice(i, i + 1000));
    for (let i = 0; i < holdRows.length; i += 1000) await tx.insert(holdingSnapshots).values(holdRows.slice(i, i + 1000));
    log(`Snapshots inserted (${snapRows.length} balance, ${holdRows.length} holding)`);

    // Daily closes for the price charts, from the same price paths (weekdays only, except crypto).
    const closes: (typeof securityPriceHistory.$inferInsert)[] = [];
    for (const ticker of new Set(HOLDINGS.map((h) => h.ticker))) {
      const h = HOLDINGS.find((x) => x.ticker === ticker)!;
      days.forEach((d, i) => {
        const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
        if (h.type !== "crypto" && (weekday === 0 || weekday === 6) && i !== days.length - 1) return;
        closes.push({ ticker, date: d, close: scalePrice(toDecimal6(h.price), pricePath.get(ticker)![i]) });
      });
    }
    for (let i = 0; i < closes.length; i += 1000) await tx.insert(securityPriceHistory).values(closes.slice(i, i + 1000)).onConflictDoNothing();

    // Market comparison funds nobody here holds (VT): a path mixed from the US and international ones, so
    // the demo's random sequence (and every figure above) stays as it was.
    const comparisonOnly = BENCHMARK_SYMBOLS.filter((s) => !pricePath.has(s));
    for (const ticker of comparisonOnly) {
      const us = pricePath.get("VTI")!;
      const intl = pricePath.get("VXUS")!;
      pricePath.set(
        ticker,
        days.map((_, i) => Math.round(us[i] * 0.62 + intl[i] * 0.38)),
      );
    }
    const vtPrice = "131.4";
    if (comparisonOnly.length) {
      await tx.insert(securityPrices).values(
        comparisonOnly.map((ticker) => ({
          ticker,
          name: "Vanguard Total World Stock ETF",
          currency: "USD",
          price: toDecimal6(vtPrice),
          previousClose: toDecimal6(vtPrice),
          dayChangeBps: 0,
          assetClass: "US stocks",
          sector: "Global Large-Stock Blend",
          exchange: "Demo",
          fetchedAt: quotedAt,
          raw: { quoteType: "ETF", category: "Global Large-Stock Blend", expensePpm: 600, profileFetchedAt: quotedAt.toISOString(), demo: true, historyStart: addDays(today, -BENCHMARK_HISTORY_DAYS) },
          historyThrough: today,
          historyFetchedAt: quotedAt,
        })),
      );
      const extra: (typeof securityPriceHistory.$inferInsert)[] = [];
      for (const ticker of comparisonOnly) {
        days.forEach((d, i) => {
          const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
          if ((weekday === 0 || weekday === 6) && i !== days.length - 1) return;
          extra.push({ ticker, date: d, close: scalePrice(toDecimal6(vtPrice), pricePath.get(ticker)![i]) });
        });
      }
      for (let i = 0; i < extra.length; i += 1000) await tx.insert(securityPriceHistory).values(extra.slice(i, i + 1000)).onConflictDoNothing();
    }

    // Dividends by ex-date for the securities that pay them: a yield's share of the day's close, quarterly on the
    // 25th of Mar/Jun/Sep/Dec unless said otherwise (monthly ones on the 1st), moved to the next weekday. Made up,
    // like the prices. Bitcoin pays nothing; the money market fund's interest isn't listed, as at Yahoo.
    const DEMO_YIELDS: Record<string, { bps: number; monthly?: boolean; months?: number[]; day?: number }> = {
      VTI: { bps: 125 },
      VXUS: { bps: 300 },
      BND: { bps: 370, monthly: true },
      VOO: { bps: 120 },
      QQQ: { bps: 55 },
      SCHD: { bps: 360 },
      VT: { bps: 180 },
      FXAIX: { bps: 120, day: 15 },
      FXNAX: { bps: 380, monthly: true },
      FSPSX: { bps: 280, months: [6, 12], day: 20 },
      AAPL: { bps: 45, months: [2, 5, 8, 11], day: 10 },
      MSFT: { bps: 70, months: [2, 5, 8, 11], day: 20 },
      NVDA: { bps: 3, day: 5 },
    };
    const dividendRows: (typeof securityDividends.$inferInsert)[] = [];
    for (const [ticker, y] of Object.entries(DEMO_YIELDS)) {
      const path = pricePath.get(ticker);
      const base = ticker === "VT" ? vtPrice : HOLDINGS.find((h) => h.ticker === ticker)?.price;
      if (!path || !base) continue;
      for (let i = 0; i < days.length - 1; i++) {
        const d = days[i];
        const month = Number(d.slice(5, 7));
        const dom = Number(d.slice(8, 10));
        const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
        if (weekday === 0 || weekday === 6) continue;
        // The first weekday on or after the day.
        const target = y.day ?? (y.monthly ? 1 : 25);
        const months = y.monthly ? null : (y.months ?? [3, 6, 9, 12]);
        if (months && !months.includes(month)) continue;
        if (dom < target || dom > target + 3) continue;
        const earlier = dividendRows.some((r) => r.ticker === ticker && r.exDate.slice(0, 7) === d.slice(0, 7));
        if (earlier) continue;
        const close = Number(scalePrice(toDecimal6(base), path[i]));
        const perShare = (close * y.bps) / 10_000 / (months ? months.length : 12);
        dividendRows.push({ ticker, exDate: d, amount: toDecimal6(perShare.toFixed(4)) });
      }
    }
    if (dividendRows.length) await tx.insert(securityDividends).values(dividendRows);

    await seedBudgetsRulesMemory(tx, household.id, uid, categoryId, acctIds, today);

    // Sync log history for demo connections.
    for (const c of CONNECTIONS.filter((x) => x.provider === "demo")) {
      await tx.insert(syncLogs).values({
        connectionId: connIds.get(c.key)!,
        householdId: household.id,
        triggeredByUserId: uid[c.owner],
        trigger: "initial",
        status: "success",
        startedAt: new Date(Date.now() - 3_600_000),
        finishedAt: new Date(Date.now() - 3_598_000),
        durationMs: 2000,
        accountsSynced: ACCOUNTS.filter((a) => a.connection === c.key).length,
        transactionsAdded: events.filter((e) => ACCOUNTS.find((a) => a.key === e.account)?.connection === c.key).length,
      });
    }

    await tx.insert(notifications).values([
      {
        householdId: household.id,
        userId: alex.id,
        type: "system",
        severity: "info",
        title: "Welcome to Wyvern Money Demo Mode",
        body: "Explore shared vs. personal accounts with the scope switcher. Jordan can't see your Summit card or 401(k).",
        url: "/accounts",
      },
      {
        householdId: household.id,
        userId: jordan.id,
        type: "system",
        severity: "info",
        title: "Welcome to Wyvern Money Demo Mode",
        body: "Alex shares the joint accounts with you; your Visa, Roth IRA and brokerage stay private.",
        url: "/accounts",
      },
    ]);

    const transfers = await detectTransfers(tx, household.id, { since: start });
    log(`Transfer pairs detected: ${transfers}`);
    log(await seedStatementAndHistory(tx, household.id, uid, acctIds, today));

    return {
      householdId: household.id,
      users: [
        { email: DEMO_USERS.alex.email, password: DEMO_PASSWORD, role: "owner" },
        { email: DEMO_USERS.jordan.email, password: DEMO_PASSWORD, role: "admin" },
      ],
      transactions: txRows.length,
      accounts: ACCOUNTS.length,
      snapshots: snapRows.length,
    };
  });
}

/** price (numeric string) × bps/10000 -> numeric(18,6) string, exact BigInt math. */
function scalePrice(price: string, bps: number): string {
  const [i, f = ""] = price.split(".");
  const scaled = BigInt(i) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
  let v = (scaled * BigInt(bps)) / 10000n;
  if (((scaled * BigInt(bps)) % 10000n) * 2n >= 10000n) v += 1n;
  const s = v.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`;
}

async function seedBudgetsRulesMemory(
  tx: Tx,
  householdId: string,
  uid: Record<Who, string>,
  categoryId: (k: string) => string | null,
  acctIds: Map<string, string>,
  today: string,
) {
  // Budgets: last 12 months + current.
  const targets: [string, number][] = [
    ["Income/Paychecks", 1_180_000],
    ["Fixed Bills/Mortgage & Rent", 134_800],
    ["Fixed Bills/Utilities", 22_000],
    ["Fixed Bills/Internet & Phone", 22_600],
    ["Fixed Bills/Insurance", 21_200],
    ["Fixed Bills/Childcare & Education", 115_000],
    ["Fixed Bills/Subscriptions", 8_000],
    ["Variable Spending/Groceries", 120_000],
    ["Variable Spending/Dining Out", 45_000],
    ["Variable Spending/Gas & Transport", 30_000],
    ["Variable Spending/Household & Home", 25_000],
    ["Variable Spending/Shopping", 35_000],
    ["Variable Spending/Pets", 10_000],
    ["Savings & Sinking Funds/Emergency Fund", 100_000],
    ["Savings & Sinking Funds/Vacation Fund", 30_000],
    ["Savings & Sinking Funds/Home Maintenance", 20_000],
    ["Savings & Sinking Funds/Investing", 75_000],
    ["personal:alex/Fun Money", 20_000],
    ["personal:alex/Hobbies", 8_000],
    ["personal:jordan/Fun Money", 20_000],
    ["personal:jordan/Personal Care", 9_000],
    ["personal:jordan/Hobbies", 9_000],
  ];
  const thisMonth = today.slice(0, 7);
  const rows: (typeof budgetAllocations.$inferInsert)[] = [];
  for (let m = 12; m >= 0; m--) {
    const month = monthStart(addMonths(thisMonth, -m));
    for (const [key, cents] of targets) {
      const id = categoryId(key);
      if (id) rows.push({ householdId, categoryId: id, month, budgetedCents: cents });
    }
  }
  await tx.insert(budgetAllocations).values(rows);

  // Tier 1 rules
  await tx.insert(rules).values([
    {
      householdId,
      scope: "family",
      name: "Payroll deposits → Paychecks",
      priority: 10,
      conditions: { payee: { op: "regex", value: "PAYROLL|DIRECT DEP" }, direction: "inflow" },
      actions: { setCategoryId: categoryId("Income/Paychecks")!, markReviewed: true },
      createdByUserId: uid.alex,
      matchCount: 50,
    },
    {
      householdId,
      scope: "family",
      name: "Interest & dividends",
      priority: 20,
      conditions: { payee: { op: "regex", value: "INTEREST PAYMENT|DIVIDEND" }, direction: "inflow" },
      actions: { setCategoryId: categoryId("Income/Interest & Dividends")! },
      createdByUserId: uid.alex,
      matchCount: 16,
    },
    {
      householdId,
      scope: "personal",
      ownerUserId: uid.alex,
      name: "Steam → Alex Hobbies",
      priority: 50,
      conditions: { payee: { op: "contains", value: "steamgames" }, accountIds: [acctIds.get("alex-card")!] },
      actions: { setCategoryId: categoryId("personal:alex/Hobbies")!, addTags: ["gaming"] },
      createdByUserId: uid.alex,
      matchCount: 12,
    },
  ]);

  // Tier 2 merchant memory (confirmed + one unconfirmed suggestion). Merchants seen only on a
  // personal account live in that owner's personal memory (family memory is visible to everyone).
  const mem: [string, string, string, boolean, number, string | null][] = [
    ["TRADER JOE'S #552 BERKELEY CA", "Trader Joe's", "Variable Spending/Groceries", true, 14, null],
    ["SAFEWAY #1711 ALBANY CA", "Safeway", "Variable Spending/Groceries", true, 9, null],
    ["COSTCO WHSE #0144 RICHMOND CA", "Costco", "Variable Spending/Groceries", true, 6, null],
    ["SQ *BLUE BOTTLE COFFEE 4421 OAKLAND CA", "Blue Bottle Coffee", "Variable Spending/Dining Out", true, 22, uid.alex],
    ["NETFLIX.COM 866-579-7172 CA", "Netflix", "Fixed Bills/Subscriptions", true, 11, uid.alex],
    ["SPOTIFY USA 877-778-1161 NY", "Spotify", "Fixed Bills/Subscriptions", true, 11, uid.jordan],
    ["COMCAST XFINITY 800-266-2278 CA", "Comcast Xfinity", "Fixed Bills/Internet & Phone", true, 11, null],
    ["SEPHORA #0412 EMERYVILLE CA", "Sephora", "personal:jordan/Personal Care", true, 5, uid.jordan],
    ["REI #0127 BERKELEY CA", "REI", "Variable Spending/Shopping", false, 1, uid.alex],
  ];
  await tx.insert(merchantMemory).values(
    mem.map(([raw, payee, cat, confirmed, conf, owner]) => ({
      householdId,
      ownerUserId: owner,
      merchantKey: normalizeMerchant(raw).key,
      cleanPayee: payee,
      categoryId: categoryId(cat),
      confidence: conf,
      isConfirmed: confirmed,
      source: "user" as const,
    })),
  );

  // Recurring series
  const rec: [string, string, number, RecurringFrequency, number, string, string, "family" | "personal", Who | null][] = [
    ["Mortgage", "joint-checking", -245_000, "monthly", 1, "Fixed Bills/Mortgage & Rent", "Golden Gate Bank Mortgage", "family", null],
    ["Bright Horizons", "joint-checking", -115_000, "monthly", 5, "Fixed Bills/Childcare & Education", "Bright Horizons", "family", null],
    ["Comcast Xfinity", "joint-checking", -8_999, "monthly", 8, "Fixed Bills/Internet & Phone", "Comcast Xfinity", "family", null],
    ["Verizon Wireless", "joint-checking", -13_512, "monthly", 11, "Fixed Bills/Internet & Phone", "Verizon Wireless", "family", null],
    ["State Farm", "joint-checking", -21_200, "monthly", 14, "Fixed Bills/Insurance", "State Farm", "family", null],
    ["PG&E", "joint-checking", -19_000, "monthly", 18, "Fixed Bills/Utilities", "PGANDE WEB ONLINE PAYMENT", "family", null],
    ["Planet Fitness", "joint-checking", -4_200, "monthly", 21, "Fixed Bills/Subscriptions", "Planet Fitness", "family", null],
    ["Netflix", "alex-card", -1_549, "monthly", 9, "Fixed Bills/Subscriptions", "Netflix", "personal", "alex"],
    ["Spotify Family", "jordan-card", -1_699, "monthly", 12, "Fixed Bills/Subscriptions", "Spotify", "personal", "jordan"],
  ];
  const thisMonthStart = monthStart(thisMonth);
  await tx.insert(recurringSeries).values(
    rec.map(([name, acct, amount, freq, day, cat, payee, scope, owner]) => {
      const dueThis = `${thisMonth}-${String(day).padStart(2, "0")}`;
      const next = dueThis >= today ? dueThis : `${addMonths(thisMonth, 1)}-${String(day).padStart(2, "0")}`;
      return {
        householdId,
        accountId: acctIds.get(acct)!,
        scope,
        ownerUserId: owner ? uid[owner] : null,
        name,
        payee: normalizeMerchant(payee).display,
        merchantKey: normalizeMerchant(payee).key,
        categoryId: categoryId(cat),
        amountCents: amount,
        // The power bill is another one every month.
        amountToleranceBps: name === "PG&E" ? 5000 : 1000,
        frequency: freq,
        anchorDate: addDays(thisMonthStart, day - 1),
        nextDueDate: next,
        isAutoDetected: scope === "family",
        isSubscription: /Netflix|Spotify|Fitness/.test(name),
      };
    }),
  );
  // A yearly plan, anchored on its one charge so far: it renews in ten days.
  await tx.insert(recurringSeries).values({
    householdId,
    accountId: acctIds.get("alex-card")!,
    scope: "personal",
    ownerUserId: uid.alex,
    name: "Disney+",
    payee: "Disney Plus",
    merchantKey: normalizeMerchant("DISNEY PLUS 888-905-7888 CA").key,
    categoryId: categoryId("Fixed Bills/Subscriptions"),
    amountCents: -13_999,
    frequency: "annual",
    anchorDate: addDays(today, 10 - 365),
    nextDueDate: addDays(today, 10),
    isSubscription: true,
  });

  // Goals: one of each kind of tracking, family and personal.
  const year = today.slice(0, 4);
  const household = (cat: string) => categoryId(cat)!;
  // A sinking fund in the budget: its budget rolls over, so what isn't spent builds up.
  await tx.update(categories).set({ budgetMode: "rollover_envelope" }).where(sql`${categories.id} = ${household("Variable Spending/Household & Home")}`);
  const made = await tx
    .insert(goals)
    .values([
      { householdId, scope: "family", createdByUserId: uid.alex, name: "Emergency fund", tracking: "accounts", targetCents: 5_000_000, targetMonth: monthStart(addMonths(thisMonth, 9)), monthlyCents: 100_000, sortOrder: 0 },
      {
        householdId,
        scope: "family",
        createdByUserId: uid.jordan,
        name: "Summer trip",
        tracking: "category",
        categoryId: household("Savings & Sinking Funds/Vacation Fund"),
        targetCents: 600_000,
        targetMonth: monthStart(addMonths(thisMonth, 7)),
        sortOrder: 1,
      },
      {
        householdId,
        scope: "family",
        createdByUserId: uid.alex,
        name: "Property tax",
        tracking: "manual",
        manualCents: 120_000,
        targetCents: 360_000,
        targetMonth: monthStart(addMonths(thisMonth, 4)),
        repeatMonths: 12,
        monthlyCents: 60_000,
        sortOrder: 2,
      },
      {
        householdId,
        scope: "family",
        createdByUserId: uid.alex,
        name: "Home upkeep",
        tracking: "category",
        categoryId: household("Variable Spending/Household & Home"),
        targetCents: 150_000,
        sortOrder: 3,
      },
      { householdId, scope: "personal", ownerUserId: uid.alex, createdByUserId: uid.alex, name: "New road bike", tracking: "manual", manualCents: 65_000, targetCents: 240_000, monthlyCents: 15_000, sortOrder: 4 },
      {
        householdId,
        scope: "personal",
        ownerUserId: uid.jordan,
        createdByUserId: uid.jordan,
        name: "Roth IRA this year",
        tracking: "accounts",
        countFrom: `${year}-01-01`,
        targetCents: 1_200_000,
        targetMonth: `${Number(year) + 1}-04-01`,
        sortOrder: 5,
      },
    ])
    .returning({ id: goals.id, name: goals.name });
  const goalId = (name: string) => made.find((g) => g.name === name)!.id;
  await tx.insert(goalAccounts).values([
    { goalId: goalId("Emergency fund"), accountId: acctIds.get("hys")! },
    { goalId: goalId("Roth IRA this year"), accountId: acctIds.get("jordan-roth")! },
  ]);

  // Alex expects last year's bonus again, and has put part of it toward the bike.
  const nextMarch = `${today.slice(5, 7) <= "03" ? year : Number(year) + 1}-03-01`;
  await tx.insert(plannedBonuses).values({
    householdId,
    ownerUserId: uid.alex,
    name: "Annual bonus",
    month: nextMarch,
    yearly: true,
    amountCents: 230_000,
    parts: [{ kind: "goal", id: goalId("New road bike"), cents: 80_000 }],
  });

  // Taxes: a few categories on tax lines, and each person's own paystubs (this year's net
  // pay is exactly the payroll deposits above, so every stub finds its deposit).
  const taxLines: [string, (typeof categories.$inferInsert)["taxLine"]][] = [
    ["Income/Paychecks", "wages"],
    ["Income/Interest & Dividends", "interest"],
    ["Variable Spending/Health & Medical", "medical"],
    ["Variable Spending/Gifts & Donations", "charity"],
  ];
  for (const [cat, line] of taxLines) {
    const id = categoryId(cat);
    if (id) await tx.update(categories).set({ taxLine: line }).where(sql`${categories.id} = ${id}`);
  }
  await seedPaystubs(tx, householdId, uid, today);
  await tx.insert(contributionSettings).values({ userId: uid.alex, householdId, hsaCoverage: "family" });

  // Alex's two retirement plans, side by side: the 401(k), the side portfolio and the joint brokerage.
  const retirement = {
    birthYear: Number(year) - 38,
    endAge: 95,
    accountIds: ["alex-401k", "alex-manual-invest", "joint-brokerage"].map((k) => acctIds.get(k)!),
    otherCents: 0,
    contributionCents: 1_800_000,
    spendingCents: 7_000_000,
    returnBps: 600,
    retiredReturnBps: 400,
    volatilityBps: 1200,
    retiredVolatilityBps: 800,
    inflationBps: 250,
    events: [{ label: "College", cents: -1_500_000, age: 50, untilAge: 53 }],
  };
  await tx.insert(retirementPlans).values([
    {
      householdId,
      ownerUserId: uid.alex,
      name: "Retire at 65",
      // Saved first, so it is listed first.
      createdAt: new Date(Date.now() - 60_000),
      plan: { ...retirement, retireAge: 65, incomes: [{ label: "Social Security", cents: 2_800_000, fromAge: 67, inflates: true }] },
    },
    {
      householdId,
      ownerUserId: uid.alex,
      name: "Retire at 60",
      plan: {
        ...retirement,
        retireAge: 60,
        spendingCents: 6_500_000,
        incomes: [{ label: "Social Security", cents: 2_300_000, fromAge: 62, inflates: true }],
      },
    },
  ]);

  // Target mixes: the family's (the Family scope) and Alex's own (All and Personal); Jordan has none yet.
  await tx.insert(investmentTargets).values([
    { householdId, scope: "family", ownerUserId: null, weights: { "US stocks": 5_500, International: 2_500, Bonds: 1_500, Cash: 500 }, bandBps: 500 },
    { householdId, scope: "personal", ownerUserId: uid.alex, weights: { "US stocks": 6_000, International: 2_000, Bonds: 1_500, Crypto: 500 }, bandBps: 500 },
  ]);
}

/** Two years of bi-weekly Acme Robotics stubs for Alex and semi-monthly Northwind Health ones for Jordan. */
/** Expected refunds on the demo's returns, and what the cards' banks don't send (a typed limit, closing days). */
/**
 * Last month's statement of the joint checking account, locked by Alex (when the seeded balances and rows add up, as
 * they should), and a few changes in the history: Jordan renames a payee, Alex adds a note.
 */
async function seedStatementAndHistory(tx: Tx, householdId: string, uid: Record<Who, string>, acctIds: Map<string, string>, today: string): Promise<string> {
  const accountId = acctIds.get("joint-checking")!;
  const { periodStart, closingDate } = defaultPeriod(null, today);
  const balanceOn = async (d: string) => {
    const [r] = await tx.execute<{ c: string }>(sql`
      select balance_cents::text as c from account_balance_snapshots where account_id = ${accountId}::uuid and snapshot_date = ${d}::date
    `);
    return r ? Number(r.c) : null;
  };
  const opening = await balanceOn(addDays(periodStart, -1));
  const closing = await balanceOn(closingDate);
  const rows = await tx
    .select({ id: transactions.id, amountCents: transactions.amountCents })
    .from(transactions)
    .where(sql`${transactions.accountId} = ${accountId}::uuid and ${transactions.date} between ${periodStart}::date and ${closingDate}::date and ${transactions.status} <> 'pending'`);
  let statement = "Statement: not locked (the seeded balances don't add up)";
  if (opening !== null && closing !== null && opening + rows.reduce((n, r) => n + r.amountCents, 0) === closing) {
    await asActor(tx, "person", uid.alex, async () => {
      const [rec] = await tx
        .insert(reconciliations)
        .values({ householdId, accountId, periodStart, closingDate, openingBalanceCents: opening, closingBalanceCents: closing, lockedByUserId: uid.alex })
        .returning({ id: reconciliations.id });
      for (let i = 0; i < rows.length; i += 500) {
        await tx
          .update(transactions)
          .set({ reconciliationId: rec.id })
          .where(inArray(transactions.id, rows.slice(i, i + 500).map((r) => r.id)));
      }
    });
    statement = `Statement locked: ${closingDate} (${rows.length} transactions)`;
  }
  // A couple of hand edits this month, so History has something to show.
  const recent = await tx
    .select({ id: transactions.id, payee: transactions.payee })
    .from(transactions)
    .where(
      sql`${transactions.accountId} = ${accountId}::uuid and ${transactions.date} > ${closingDate}::date and ${transactions.reconciliationId} is null and not ${transactions.isTransfer}`,
    )
    // A grocery run first (its rename reads naturally), then the earliest other row.
    .orderBy(sql`(${transactions.payee} ilike '%trader joe%' or ${transactions.payee} ilike '%safeway%') desc`, transactions.date)
    .limit(2);
  if (recent[0]) {
    await asActor(tx, "person", uid.jordan, () =>
      tx.update(transactions).set({ payee: `${recent[0].payee} (weekly shop)`, userModifiedAt: new Date(), userModifiedBy: uid.jordan }).where(sql`${transactions.id} = ${recent[0].id}::uuid`),
    );
  }
  if (recent[1]) {
    await asActor(tx, "person", uid.alex, () =>
      tx.update(transactions).set({ notes: "Check this against the receipt", userModifiedAt: new Date(), userModifiedBy: uid.alex }).where(sql`${transactions.id} = ${recent[1].id}::uuid`),
    );
  }
  return statement;
}

async function seedRefundsAndCards(
  tx: Tx,
  householdId: string,
  uid: Record<Who, string>,
  acctIds: Map<string, string>,
  rows: (typeof transactions.$inferInsert)[],
  today: string,
) {
  const ids = await tx
    .select({ id: transactions.id, externalId: transactions.externalId })
    .from(transactions)
    .where(sql`${transactions.householdId} = ${householdId}::uuid`);
  const idOf = new Map(ids.map((r) => [r.externalId, r.id]));
  const find = (account: string, description: string) => {
    const row = rows.find((r) => r.accountId === acctIds.get(account) && r.rawDescription === description);
    return row ? idOf.get(row.externalId!)! : null;
  };
  const nordstrom = find("jordan-card", "NORDSTROM #0427 WALNUT CREEK CA");
  const nordstromBack = find("jordan-card", "NORDSTROM #0427 RETURN");
  const zappos = find("alex-card", "ZAPPOS.COM 800-927-7671 NV");
  const united = find("joint-checking", "UNITED AIRLINES 0162345678901 TX");
  const refunds: (typeof expectedRefunds.$inferInsert)[] = [];
  if (nordstrom && nordstromBack) {
    refunds.push({
      householdId,
      transactionId: nordstrom,
      createdByUserId: uid.jordan,
      amountCents: 6_450,
      expectedBy: addDays(today, -26),
      note: "Returned the boots",
      status: "received",
      receivedTransactionId: nordstromBack,
      receivedCents: 6_450,
      receivedOn: addDays(today, -31),
      resolvedAt: new Date(),
      resolvedByUserId: uid.jordan,
    });
  }
  if (zappos) refunds.push({ householdId, transactionId: zappos, createdByUserId: uid.alex, amountCents: 8_995, expectedBy: addDays(today, 4), note: "Sent back, wrong size" });
  if (united) refunds.push({ householdId, transactionId: united, createdByUserId: uid.alex, amountCents: 38_400, expectedBy: addDays(today, -6), note: "Cancelled flight" });
  if (refunds.length) await tx.insert(expectedRefunds).values(refunds);

  // Jordan's card feed sends no limit: it's typed, with the closing day; Alex's closing day is typed too.
  const card = (limitCents: number | null, closingDay: number) => ({ card: { limitCents, closingDay, updatedAt: new Date().toISOString() } });
  await tx
    .update(accounts)
    .set({ creditLimitCents: null, metadata: card(800_000, 24) })
    .where(sql`${accounts.id} = ${acctIds.get("jordan-card")!}::uuid`);
  await tx
    .update(accounts)
    .set({ metadata: card(null, 21) })
    .where(sql`${accounts.id} = ${acctIds.get("alex-card")!}::uuid`);
}

async function seedPaystubs(tx: Tx, householdId: string, uid: Record<Who, string>, today: string) {
  type Deductions = { federal: number; state: number; socialSecurity: number; medicare: number; otherTax: number; retirement: number; hsa: number; medical: number; dental: number; vision: number };
  const FIELDS = ["federal", "state", "socialSecurity", "medicare", "otherTax", "retirement", "hsa", "medical", "dental", "vision"] as const;
  /** One year's stubs of a job: its lines of pay, a bonus on one check, and what comes out. */
  type Job = { employer: string; days: string[]; periodDays: number; label: string; hours?: string; rate?: string; pay: number; deductions: Deductions; bonus?: { index: number; label: string; cents: number } };

  // Gross − deductions = net, to the cent: this year's nets are the deposits seeded above.
  const alexNow: Deductions = { federal: 34_500, state: 14_034, socialSecurity: 24_986, medicare: 5_844, otherTax: 3_436, retirement: 25_200, hsa: 7_500, medical: 6_800, dental: 1_700, vision: 1_000 };
  const alexThen: Deductions = { ...alexNow, federal: 32_400, state: 13_300, socialSecurity: 23_746, medicare: 5_554, otherTax: 3_300, retirement: 24_000 };
  const jordanNow: Deductions = { federal: 30_000, state: 12_173, socialSecurity: 19_716, medicare: 4_611, otherTax: 0, retirement: 16_500, hsa: 0, medical: 9_600, dental: 1_600, vision: 800 };
  const jordanThen: Deductions = { ...jordanNow, federal: 28_700, state: 11_600, socialSecurity: 18_972, medicare: 4_437, retirement: 15_900 };

  const year = Number(today.slice(0, 4));
  const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
  // Every other Friday: this year's from the same Friday as always, last year's counted back from it.
  let friday = addDays(today, -365);
  while (dow(friday) !== 5) friday = addDays(friday, 1);
  for (; friday >= `${year - 1}-01-15`; friday = addDays(friday, -14));
  const fridays: string[] = [];
  for (; friday <= today; friday = addDays(friday, 14)) fridays.push(friday);
  const halfMonths: string[] = [];
  for (let m = `${year - 1}-01`; m <= today.slice(0, 7); m = addMonths(m, 1)) {
    for (const day of [`${m}-15`, addDays(monthStart(addMonths(m, 1)), -1)]) if (day <= today) halfMonths.push(day);
  }
  const of = (days: string[], y: number) => days.filter((d) => d.startsWith(String(y)));

  const jobs: [Who, Job][] = [
    ["alex", { employer: "Acme Robotics, Inc.", days: of(fridays, year - 1), periodDays: 13, label: "Regular", hours: "80.00", rate: "50.00", pay: 400_000, deductions: alexThen, bonus: { index: 5, label: "Annual Bonus", cents: 350_000 } }],
    ["alex", { employer: "Acme Robotics, Inc.", days: of(fridays, year), periodDays: 13, label: "Regular", hours: "80.00", rate: "52.50", pay: 420_000, deductions: alexNow }],
    ["jordan", { employer: "Northwind Health", days: of(halfMonths, year - 1), periodDays: 14, label: "Salary", pay: 318_000, deductions: jordanThen }],
    ["jordan", { employer: "Northwind Health", days: of(halfMonths, year), periodDays: 14, label: "Salary", pay: 330_000, deductions: jordanNow }],
  ];

  const all = jobs.flatMap(([who, job]) => {
    let gross = 0;
    let net = 0;
    const toDate = Object.fromEntries(FIELDS.map((k) => [k, 0])) as Deductions;
    return job.days.map((payDate, i) => {
      const bonus = job.bonus?.index === i ? job.bonus.cents : 0;
      // A bonus is taxed on its own: 22% federal, 4.25% state, 7.65% Social Security and Medicare.
      const taken: Deductions = {
        ...job.deductions,
        federal: job.deductions.federal + Math.round(bonus * 0.22),
        state: job.deductions.state + Math.round(bonus * 0.0425),
        socialSecurity: job.deductions.socialSecurity + Math.round(bonus * 0.062),
        medicare: job.deductions.medicare + Math.round(bonus * 0.0145),
      };
      const pay = job.pay + bonus;
      const kept = pay - FIELDS.reduce((sum, k) => sum + taken[k], 0);
      gross += pay;
      net += kept;
      for (const k of FIELDS) toDate[k] += taken[k];
      const c = (v: number) => (v ? v : null);
      const bonusToDate = job.bonus && i >= job.bonus.index ? job.bonus.cents : 0;
      return {
        householdId,
        ownerUserId: uid[who],
        source: "manual" as const,
        employer: job.employer,
        payDate,
        periodStart: addDays(payDate, -job.periodDays - 5),
        periodEnd: addDays(payDate, -6),
        grossCents: pay,
        ytdGrossCents: gross,
        netCents: kept,
        ytdNetCents: net,
        federalCents: taken.federal,
        ytdFederalCents: toDate.federal,
        stateCents: taken.state,
        ytdStateCents: toDate.state,
        socialSecurityCents: taken.socialSecurity,
        ytdSocialSecurityCents: toDate.socialSecurity,
        medicareCents: taken.medicare,
        ytdMedicareCents: toDate.medicare,
        otherTaxCents: c(taken.otherTax),
        ytdOtherTaxCents: c(toDate.otherTax),
        retirementCents: c(taken.retirement),
        ytdRetirementCents: c(toDate.retirement),
        hsaCents: c(taken.hsa),
        ytdHsaCents: c(toDate.hsa),
        medicalCents: c(taken.medical),
        ytdMedicalCents: c(toDate.medical),
        dentalCents: c(taken.dental),
        ytdDentalCents: c(toDate.dental),
        visionCents: c(taken.vision),
        ytdVisionCents: c(toDate.vision),
        earnings: [
          { label: job.label, hours: job.hours ?? null, rate: job.rate ?? null, cents: job.pay, ytd: job.pay * (i + 1), untaxed: false },
          ...(job.bonus && bonusToDate ? [{ label: job.bonus.label, hours: null, rate: null, cents: c(bonus), ytd: bonusToDate, untaxed: false }] : []),
        ],
        addsUp: true,
      };
    });
  });
  if (all.length) await tx.insert(paystubs).values(all);
}

/** Instrumentation hook: seed only when the database has no users. */
export async function seedDemoIfEmpty(log: (m: string) => void = console.log) {
  if (await demoAlreadySeeded()) return false;
  log("[demo] Empty database and SEED_DEMO_ON_EMPTY=true — seeding Demo Mode household...");
  const res = await seedDemo({ log: (m) => log(`[demo] ${m}`) });
  log(`[demo] Done. Sign in as ${res.users.map((u) => u.email).join(" or ")} / ${DEMO_PASSWORD}`);
  return true;
}
