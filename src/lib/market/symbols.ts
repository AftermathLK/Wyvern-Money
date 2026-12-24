/**
 * Which Yahoo symbol a holding is quoted by, and what a refresh without a price means (plain; `quotes.ts` does the
 * asking).
 */
import type { SecurityType } from "@/lib/db/schema";

const TICKER_RE = /^[A-Z0-9][A-Z0-9.^=\-]{0,19}$/;

export function normalizeTicker(t: string | null | undefined): string | null {
  const s = t?.trim().toUpperCase();
  return s && TICKER_RE.test(s) ? s : null;
}

/**
 * Coins Yahoo lists under another symbol than wallets report: renamed coins (Coinbase's CGLD is
 * Celo; MATIC became POL) and symbols two coins share, where Yahoo adds an id.
 */
const CRYPTO_ALIASES: Record<string, string> = {
  CGLD: "CELO-USD",
  COMP: "COMP5692-USD",
  GRT: "GRT6719-USD",
  MATIC: "POL28321-USD",
  UNI: "UNI7083-USD",
};

/**
 * Share classes some brokers write without the dot (BRKB), by the symbol Yahoo has them under. A list, not a rule: most
 * tickers ending in A or B are companies of their own, and Yahoo itself has a few classes undotted (WLYB). Each was looked up:
 * Yahoo has a price for the dashed symbol and nothing for the undotted one.
 */
const UNDOTTED_CLASSES = new Map(
  [
    "AGM-A", "AKO-A", "AKO-B", "BF-A", "BF-B", "BIO-B", "BRK-A", "BRK-B", "CRD-A", "CRD-B", "GEF-B",
    "GTN-A", "HEI-A", "HVT-A", "LEN-B", "MKC-V", "MOG-A", "MOG-B", "PBR-A", "TAP-A", "UHAL-B", "WSO-B",
  ].map((s) => [s.replace("-", ""), s]),
);

/**
 * The Yahoo symbol a holding is quoted by, and the key of its `security_prices` row. Crypto trades
 * as "<COIN>-USD" (a bare BTC, ETH or AMP is a US stock or fund); a US share class takes a dash
 * (BRK.B or BRKB → BRK-B) while exchange suffixes such as SHOP.TO or VOD.L stay as they are.
 */
export function quoteSymbol(ticker: string | null | undefined, securityType: SecurityType | null | undefined): string | null {
  const t = normalizeTicker(ticker);
  if (!t) return null;
  const coin = securityType === "crypto" ? t.replace(/-USD$/, "") : t.endsWith("-USD") ? t.slice(0, -4) : null;
  if (coin !== null) return CRYPTO_ALIASES[coin] ?? (coin.includes("-") ? t : `${coin}-USD`);
  return UNDOTTED_CLASSES.get(t) ?? (/^[A-Z]{1,5}\.[A-C]$/.test(t) ? t.replace(".", "-") : t);
}

/**
 * The symbols a refresh got no price for, in two kinds. `notListed`: Yahoo answered and has never had a price for it, such as
 * a retirement plan's own fund code or a bank's cash sweep; nothing is wrong and the holding keeps its institution's price.
 * `failed`: a symbol it priced before, a request that got no answer, or a run in which Yahoo priced nothing at all.
 */
export function sortUnpriced(
  unpriced: readonly string[],
  run: { pricedBefore: ReadonlySet<string>; unanswered: ReadonlySet<string>; yahooWorks: boolean },
): { failed: string[]; notListed: string[] } {
  const isNotListed = (t: string) => run.yahooWorks && !run.pricedBefore.has(t) && !run.unanswered.has(t);
  return { failed: unpriced.filter((t) => !isNotListed(t)), notListed: unpriced.filter(isNotListed) };
}
