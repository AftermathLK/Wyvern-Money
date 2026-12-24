// Cron-safe (no `server-only`): the books check (`src/lib/books/check.ts`) reads these as each person.
import { inArray, sql } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { addDays, type ISODate } from "@/lib/dates";
import { holdings, securityPrices, type AccountClass, type SecurityType } from "@/lib/db/schema";
import { DIVIDEND_LOOKBACK_DAYS, dividendFacts, dividendsKnownFrom, isCashLike, type DividendFacts, type DividendPayment } from "@/lib/finance/dividends";
import {
  ASSET_CLASSES,
  addDecimals,
  classifyAsset,
  readLots,
  sectorLabel,
  type AssetClass,
  type Lot,
} from "@/lib/finance/investments";
import { EXPENSE_MAX_PPM, isFund } from "@/lib/finance/fund-fees";
import { normalizeTicker, QUOTE_MAX_AGE_MS, quoteSymbol } from "@/lib/market/quotes";
import { percentBps, quantityTimesPriceToCents, sumCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";

export const INVESTMENT_CLASSES: ReadonlySet<AccountClass> = new Set(["investment", "retirement"]);

export interface PositionView {
  holdingId: string;
  accountId: string;
  accountName: string;
  quantity: string;
  price: string;
  valueCents: Cents;
  costBasisCents: Cents | null;
  dayChangeCents: Cents | null;
  isManual: boolean;
  editable: boolean;
  lots: Lot[];
  priceOverride: boolean;
  /** quote: cached market quote · institution: as synced · manual: hand-entered · cost: no quote yet, last purchase price. */
  priceSource: "quote" | "institution" | "manual" | "cost";
  priceAsOf: string | null;
  /** The fund's yearly cost typed on this holding (ppm), which wins over Yahoo's. */
  typedExpensePpm: number | null;
  /** The caller may type that cost (editor access on the account, any provider). */
  feeEditable: boolean;
}

export interface HoldingRowView {
  key: string;
  ticker: string | null;
  name: string;
  securityType: SecurityType;
  assetClass: AssetClass;
  sector: string;
  quantity: string;
  price: string;
  valueCents: Cents;
  /** Cost basis of positions that report one; null when none do. */
  costBasisCents: Cents | null;
  /** Gain over the positions with a cost basis. */
  gainCents: Cents | null;
  gainBps: number | null;
  dayChangeCents: Cents | null;
  dayChangeBps: number | null;
  weightBps: number;
  /** A fund, with a yearly cost (`isFund`); stocks, bonds, crypto, options and cash aren't. */
  fund: boolean;
  /** Yahoo's yearly cost for the ticker (ppm), when its fund profile gave one. */
  fetchedExpensePpm: number | null;
  /** What a share pays in a year and when it next goes ex-dividend, from the stored dividends (`finance/dividends.ts`). */
  dividends: DividendFacts;
  positions: PositionView[];
}

export interface AllocationSlice {
  label: string;
  valueCents: Cents;
  weightBps: number;
}

export interface InvestmentAccountView {
  id: string;
  name: string;
  institution: string | null;
  accountClass: AccountClass;
  valueCents: Cents;
  holdingCount: number;
  isManual: boolean;
  editable: boolean;
  /** Left out of the list; its value still counts in the total. */
  isHidden: boolean;
}

export interface InvestmentsPageData {
  scope: Scope;
  totals: {
    valueCents: Cents;
    costBasisCents: Cents;
    gainCents: Cents;
    gainBps: number | null;
    dayChangeCents: Cents;
    dayChangeBps: number | null;
    /** Value of positions that lack a cost basis (excluded from gain). */
    noBasisValueCents: Cents;
  };
  holdings: HoldingRowView[];
  byClass: AllocationSlice[];
  bySector: AllocationSlice[];
  accounts: InvestmentAccountView[];
  quotes: { oldest: string | null; newest: string | null; stale: boolean; tickers: number };
}

/**
 * The accounts the Investments page covers, of those the caller can see in the scope: investment-class
 * accounts, plus any other that reports holdings (e.g. an HSA); never archived, nor in another currency than the household's
 * (the page adds everything up). With their holdings.
 */
export async function listInvestmentAccounts(auth: AuthContext, scope: Scope) {
  const all = (await listAccessibleAccounts(auth, scope)).filter((a) => !a.foreign);
  const rows = all.length ? await db.select().from(holdings).where(inArray(holdings.accountId, all.map((a) => a.id))) : [];
  const withHoldings = new Set(rows.map((r) => r.accountId));
  const accounts = all.filter((a) => !a.isArchived && (INVESTMENT_CLASSES.has(a.accountClass) || withHoldings.has(a.id)));
  const ids = new Set(accounts.map((a) => a.id));
  return { accounts, holdings: rows.filter((r) => ids.has(r.accountId)) };
}

/** Each symbol's dividends of the last `DIVIDEND_LOOKBACK_DAYS` up to today, and the day its stored prices start. Market data. */
async function dividendInputs(symbols: string[], today: ISODate) {
  const payments = new Map<string, DividendPayment[]>();
  const firstClose = new Map<string, ISODate>();
  if (!symbols.length) return { payments, firstClose };
  const list = sql.join(symbols.map((t) => sql`${t}`), sql`, `);
  const [paid, starts] = await Promise.all([
    db.execute(sql`
      select ticker, ex_date::text as date, amount::text as amount from security_dividends
      where ticker in (${list}) and ex_date > ${addDays(today, -DIVIDEND_LOOKBACK_DAYS)}::date and ex_date <= ${today}::date
    `) as unknown as Promise<{ ticker: string; date: string; amount: string }[]>,
    db.execute(sql`
      select ticker, min(date)::text as first from security_price_history where ticker in (${list}) group by ticker
    `) as unknown as Promise<{ ticker: string; first: string }[]>,
  ]);
  for (const p of paid) payments.set(p.ticker, [...(payments.get(p.ticker) ?? []), { date: p.date, amount: p.amount }]);
  for (const s of starts) firstClose.set(s.ticker, s.first);
  return { payments, firstClose };
}

/** Holdings across every investment account the caller can see in the scope, valued with cached quotes. */
export async function getInvestmentsPageData(auth: AuthContext, scope: Scope, today: ISODate): Promise<InvestmentsPageData> {
  const { accounts, holdings: rows } = await listInvestmentAccounts(auth, scope);
  const byAccount = new Map(accounts.map((a) => [a.id, a]));
  const symbols = [...new Set(rows.map((r) => quoteSymbol(r.ticker, r.securityType)).filter((t): t is string => !!t))];
  const quotes = symbols.length ? await db.select().from(securityPrices).where(inArray(securityPrices.ticker, symbols)) : [];
  const quoteBy = new Map(quotes.map((q) => [q.ticker, q]));
  const paid = await dividendInputs(symbols, today);

  const groups = new Map<string, { meta: Omit<HoldingRowView, "quantity" | "valueCents" | "costBasisCents" | "gainCents" | "gainBps" | "dayChangeCents" | "dayChangeBps" | "weightBps" | "positions" | "price">; positions: PositionView[]; price: string }>();
  const quoteRaw = (q: (typeof quotes)[number] | undefined) => (q?.raw ?? {}) as { quoteType?: unknown; expensePpm?: unknown; historyStart?: unknown };
  const fetchedPpm = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= EXPENSE_MAX_PPM ? (v as number) : null);
  for (const h of rows) {
    const acct = byAccount.get(h.accountId);
    if (!acct) continue;
    const ticker = normalizeTicker(h.ticker);
    const symbol = quoteSymbol(h.ticker, h.securityType);
    const quote = symbol ? quoteBy.get(symbol) : undefined;
    const q = quote?.currency === h.currency ? quote : undefined; // a price in another currency isn't this holding's
    const meta = (h.metadata ?? {}) as { lots?: unknown; priceOverride?: boolean };
    const override = !!meta.priceOverride;
    const manualHolding = h.isManual && acct.provider === "manual";
    // Manual holdings are always valued from the quote. For synced holdings a cached quote newer
    // than the institution's price wins (display only — synced balances aren't rewritten).
    const useQuote = !!q && !override && (manualHolding || !h.priceAsOf || q.fetchedAt > h.priceAsOf);
    const price = useQuote ? q!.price : h.price;
    const value = useQuote ? quantityTimesPriceToCents(h.quantity, q!.price) : h.marketValueCents;
    const dayChange = q?.previousClose && !override ? value - quantityTimesPriceToCents(h.quantity, q.previousClose) : null;
    const assetClass = (quote?.assetClass as AssetClass | null) && ASSET_CLASSES.includes(quote!.assetClass as AssetClass)
      ? (quote!.assetClass as AssetClass)
      : classifyAsset({ ticker, name: h.name ?? quote?.name ?? null, securityType: h.securityType });
    const key = ticker ?? `key:${h.securityKey}`;
    const g = groups.get(key) ?? {
      meta: {
        key,
        ticker,
        name: h.name || quote?.name || ticker || h.securityKey,
        securityType: h.securityType,
        assetClass,
        sector: sectorLabel(assetClass, quote?.sector),
        fund: isFund(typeof quoteRaw(quote).quoteType === "string" ? (quoteRaw(quote).quoteType as string) : null, h.securityType),
        fetchedExpensePpm: fetchedPpm(quoteRaw(quote).expensePpm),
        dividends: isCashLike(typeof quoteRaw(quote).quoteType === "string" ? (quoteRaw(quote).quoteType as string) : null, h.securityType)
          ? { status: "cash" }
          : !symbol || (quote && !q)
            ? { status: "unknown", reason: "no_ticker" }
            : dividendFacts(paid.payments.get(symbol) ?? [], today, dividendsKnownFrom(quoteRaw(quote).historyStart, paid.firstClose.get(symbol) ?? null)),
      },
      positions: [],
      price,
    };
    g.positions.push({
      holdingId: h.id,
      accountId: acct.id,
      accountName: acct.customName || acct.name,
      quantity: h.quantity,
      price,
      valueCents: value,
      costBasisCents: h.costBasisCents,
      dayChangeCents: dayChange,
      isManual: manualHolding,
      editable: manualHolding && (acct.accessLevel === "owner" || acct.accessLevel === "editor"),
      lots: readLots(meta as Record<string, unknown>),
      priceOverride: override,
      priceSource: override ? "manual" : useQuote ? "quote" : manualHolding ? "cost" : "institution",
      priceAsOf: (useQuote ? q!.fetchedAt : h.priceAsOf)?.toISOString() ?? null,
      typedExpensePpm: h.expenseRatioPpm,
      feeEditable: acct.accessLevel === "owner" || acct.accessLevel === "editor",
    });
    groups.set(key, g);
  }

  const holdingRows: HoldingRowView[] = [...groups.values()].map(({ meta, positions, price }) => {
    const valueCents = sumCents(positions.map((p) => p.valueCents));
    const withBasis = positions.filter((p) => p.costBasisCents !== null);
    const costBasisCents = withBasis.length ? sumCents(withBasis.map((p) => p.costBasisCents!)) : null;
    const gainCents = withBasis.length ? sumCents(withBasis.map((p) => p.valueCents)) - costBasisCents! : null;
    const withDay = positions.filter((p) => p.dayChangeCents !== null);
    const dayChangeCents = withDay.length ? sumCents(withDay.map((p) => p.dayChangeCents!)) : null;
    const dayBase = withDay.length ? sumCents(withDay.map((p) => p.valueCents)) - (dayChangeCents ?? 0) : 0;
    return {
      ...meta,
      quantity: addDecimals(positions.map((p) => p.quantity)),
      price,
      valueCents,
      costBasisCents,
      gainCents,
      gainBps: costBasisCents ? percentBps(gainCents!, costBasisCents) : null,
      dayChangeCents,
      dayChangeBps: dayChangeCents !== null && dayBase ? percentBps(dayChangeCents, dayBase) : null,
      weightBps: 0,
      positions: positions.sort((a, b) => b.valueCents - a.valueCents),
    };
  });
  const total = sumCents(holdingRows.map((h) => h.valueCents));
  for (const h of holdingRows) h.weightBps = total ? percentBps(h.valueCents, total) : 0;
  holdingRows.sort((a, b) => b.valueCents - a.valueCents);

  const allocation = (keyOf: (h: HoldingRowView) => string): AllocationSlice[] => {
    const m = new Map<string, Cents>();
    for (const h of holdingRows) m.set(keyOf(h), (m.get(keyOf(h)) ?? 0) + h.valueCents);
    return [...m.entries()]
      .map(([label, valueCents]) => ({ label, valueCents, weightBps: total ? percentBps(valueCents, total) : 0 }))
      .filter((s) => s.valueCents !== 0)
      .sort((a, b) => b.valueCents - a.valueCents);
  };

  const basisRows = holdingRows.flatMap((h) => h.positions).filter((p) => p.costBasisCents !== null);
  const costBasisCents = sumCents(basisRows.map((p) => p.costBasisCents!));
  const gainCents = sumCents(basisRows.map((p) => p.valueCents)) - costBasisCents;
  const dayRows = holdingRows.flatMap((h) => h.positions).filter((p) => p.dayChangeCents !== null);
  const dayChangeCents = sumCents(dayRows.map((p) => p.dayChangeCents!));
  const dayBase = sumCents(dayRows.map((p) => p.valueCents)) - dayChangeCents;
  const fetched = quotes.map((q) => q.fetchedAt.getTime()).sort((a, b) => a - b);

  return {
    scope,
    totals: {
      valueCents: total,
      costBasisCents,
      gainCents,
      gainBps: costBasisCents ? percentBps(gainCents, costBasisCents) : null,
      dayChangeCents,
      dayChangeBps: dayBase ? percentBps(dayChangeCents, dayBase) : null,
      noBasisValueCents: total - sumCents(basisRows.map((p) => p.valueCents)),
    },
    holdings: holdingRows,
    byClass: allocation((h) => h.assetClass),
    bySector: allocation((h) => h.sector),
    accounts: accounts
      .map((a) => {
        const own = holdingRows.flatMap((h) => h.positions).filter((p) => p.accountId === a.id);
        return {
          id: a.id,
          name: a.customName || a.name,
          institution: a.institutionName,
          accountClass: a.accountClass,
          valueCents: own.length ? sumCents(own.map((p) => p.valueCents)) : a.currentBalanceCents,
          holdingCount: own.length,
          isManual: a.provider === "manual",
          editable: a.provider === "manual" && (a.accessLevel === "owner" || a.accessLevel === "editor"),
          isHidden: a.isHidden,
        };
      })
      .sort((a, b) => b.valueCents - a.valueCents),
    quotes: {
      oldest: fetched.length ? new Date(fetched[0]).toISOString() : null,
      newest: fetched.length ? new Date(fetched[fetched.length - 1]).toISOString() : null,
      stale: !fetched.length || Date.now() - fetched[0] > QUOTE_MAX_AGE_MS,
      tickers: symbols.length,
    },
  };
}
