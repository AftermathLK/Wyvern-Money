import { and, eq } from "drizzle-orm";
import { recheckActiveAccounts } from "@/lib/auth/access";
import type { Tx } from "@/lib/db";
import { accounts, holdings, securityPrices, type SecurityType } from "@/lib/db/schema";
import { recomputeManualAccount, quoteSymbol } from "@/lib/market/quotes";
import { quantityTimesPriceToCents } from "@/lib/money";
import { lockAccounts } from "./entry-balance";
import { aggregateLots, readLots, type Lot } from "./investments";

/**
 * Writing a manual holding's tax lots (cron-safe). The lots are one list in `holdings.metadata`, so every change reads the
 * list under the account's lock and writes it back in the same transaction: two lots saved at once are both kept.
 */

export const HOLDING_TEXT = {
  archived: "This account is archived: restore it to change its holdings.",
  merged: "This feed is merged into another account: change the holdings there.",
};

type Metadata = Record<string, unknown>;
type Holding = typeof holdings.$inferSelect;

/** Inside a holding write, before anything is read: the account locked (its balance is recomputed) and still taking writes. */
export async function lockHoldingAccount(tx: Tx, accountId: string) {
  await lockAccounts(tx, [accountId]);
  await recheckActiveAccounts(tx, [accountId], HOLDING_TEXT);
}

/** Value lots at: a manual override, else the cached quote, else the latest lot's cost per share. */
async function unitPriceFor(tx: Tx, symbol: string | null, override: string | null, lots: Lot[], currency: string) {
  if (override) return override;
  const q = symbol ? await tx.query.securityPrices.findFirst({ where: eq(securityPrices.ticker, symbol) }) : undefined;
  if (q?.currency === currency) return q.price; // one in another currency isn't this holding's price
  const latest = [...lots].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  return latest?.costPerShare ?? "0";
}

/** What the lots make of a holding: its quantity, cost, price and value. */
async function valuesOf(tx: Tx, symbol: string | null, lots: Lot[], metadata: Metadata, currency: string) {
  const agg = aggregateLots(lots);
  const override = metadata.priceOverride ? String(metadata.price ?? "") || null : null;
  const price = await unitPriceFor(tx, symbol, override, lots, currency);
  return {
    quantity: agg.quantity,
    costBasisCents: agg.costBasisCents,
    price,
    marketValueCents: quantityTimesPriceToCents(agg.quantity, price),
    priceAsOf: new Date(),
    metadata: { ...metadata, lots },
    updatedAt: new Date(),
  };
}

export interface NewLot {
  accountId: string;
  /** Normalized; also the holding's key in its account. */
  ticker: string;
  name: string | null;
  securityType: SecurityType;
  lot: Lot;
}

/**
 * Add a tax lot, creating the manual holding on first use, and revalue the account. Null when the security comes from a
 * connected institution (nothing is written). `symbol` is the quote the holding now follows, null when priced by hand.
 */
export async function addLot(tx: Tx, d: NewLot): Promise<{ symbol: string | null } | null> {
  await lockHoldingAccount(tx, d.accountId);
  const [existing] = await tx
    .select()
    .from(holdings)
    .where(and(eq(holdings.accountId, d.accountId), eq(holdings.securityKey, d.ticker)));
  if (existing && !existing.isManual) return null;
  let metadata = (existing?.metadata as Metadata | null | undefined) ?? {};
  // Cash positions are worth $1 a unit and never quoted (a "CASH" ticker is a real stock).
  if (d.securityType === "cash" && !metadata.priceOverride) metadata = { ...metadata, priceOverride: true, price: "1.000000" };
  const symbol = quoteSymbol(d.ticker, d.securityType);
  const [account] = await tx.select({ currency: accounts.currency }).from(accounts).where(eq(accounts.id, d.accountId));
  const currency = existing?.currency ?? account.currency;
  const values = {
    name: d.name || existing?.name || null,
    securityType: d.securityType,
    ...(await valuesOf(tx, symbol, [...readLots(metadata), d.lot], metadata, currency)),
  };
  if (existing) await tx.update(holdings).set(values).where(eq(holdings.id, existing.id));
  else await tx.insert(holdings).values({ accountId: d.accountId, securityKey: d.ticker, ticker: d.ticker, isManual: true, currency, ...values });
  await recomputeManualAccount(tx, d.accountId);
  return { symbol: metadata.priceOverride ? null : symbol };
}

/**
 * Change an existing manual holding's lots or price and revalue the account. `change` gets them as they are now and returns
 * them as they should be (no lots = the holding goes), or a string saying why not: then nothing is written and the string
 * comes back.
 */
export async function changeLots(
  tx: Tx,
  holding: Pick<Holding, "id" | "accountId">,
  change: (now: { lots: Lot[]; metadata: Metadata }) => { lots: Lot[]; metadata: Metadata } | string,
): Promise<string | null> {
  await lockHoldingAccount(tx, holding.accountId);
  const [now] = await tx.select().from(holdings).where(eq(holdings.id, holding.id));
  if (!now) return "That holding no longer exists.";
  const metadata = (now.metadata as Metadata | null) ?? {};
  const next = change({ lots: readLots(metadata), metadata });
  if (typeof next === "string") return next;
  if (!next.lots.length) await tx.delete(holdings).where(eq(holdings.id, now.id));
  else {
    const symbol = quoteSymbol(now.securityKey, now.securityType);
    await tx
      .update(holdings)
      .set(await valuesOf(tx, symbol, next.lots, next.metadata, now.currency))
      .where(eq(holdings.id, now.id));
  }
  await recomputeManualAccount(tx, now.accountId);
  return null;
}
