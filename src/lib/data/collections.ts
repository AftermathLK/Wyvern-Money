/**
 * Collections (Investments → Collections) and the collectibles sold for Taxes. Cron-safe (read by the books check).
 *
 * A collection is an account the viewer can see (`listAccessibleAccounts` of the scope) marked as one; its items and
 * photos follow it. A purchase or sale linked to a transaction shows only when the viewer can see that transaction's
 * account; otherwise the item says it's linked and nothing else (no date, amount, payee or receipts). A price alert
 * belongs to the person who set it: each viewer reads only their own.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { accessibleAccountIdsQuery, getAccountAccess, listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { accounts, aiSettings, collectionCosts, collectionItems, collectionPhotos, collectionReceipts, collectionSettings, transactionReceipts, transactions } from "@/lib/db/schema";
import { addDays, type ISODate } from "@/lib/dates";
import { itemFacts } from "@/lib/finance/collection-balance";
import { priceKey, priceKeyString, unitFrom, type ItemAlert, type ItemPricingState } from "@/lib/finance/collectible-prices";
import { priceDay, priceHistory, PRICE_STALE_DAYS } from "@/lib/market/collectible-history";
import {
  collectionTotals,
  costBasis,
  heldOverAYear,
  isCollectionAccount,
  saleGain,
  soldInYear,
  valueOn,
  type CollectibleKind,
  type CollectionTotals,
  type CostKind,
  type Grader,
  type ItemFacts,
  type SaleTotals,
  type SoldRow,
} from "@/lib/finance/collections";
import type { Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";

export type LinkedTransaction =
  | {
      visible: true;
      id: string;
      date: ISODate;
      amountCents: Cents;
      payee: string;
      accountName: string;
      receipts: { id: string; fileName: string; contentType: string }[];
    }
  | { visible: false };

export interface CollectionItemView extends ItemFacts {
  id: string;
  accountId: string;
  kind: CollectibleKind;
  name: string;
  setName: string | null;
  number: string | null;
  grade: string | null;
  grader: Grader | null;
  certNumber: string | null;
  notes: string | null;
  basis: Cents;
  /** Worth today (0 once sold). */
  value: Cents;
  /** Sold: proceeds − selling costs − basis. Held: value − basis. */
  gain: Cents;
  longTerm: boolean | null;
  photos: { id: string; fileName: string }[];
  purchase: LinkedTransaction | null;
  sale: LinkedTransaction | null;
  /** The market price it's linked to, and whether its worth follows it. */
  pricing: ItemPricingState | null;
  /** The price of one: the newest stored (`stale` when older than a few days) and the last 90 days of them. */
  market: { per: Cents; day: ISODate; stale: boolean; history: { day: ISODate; cents: Cents }[] } | null;
  /** The viewer's own price alert on it (never anyone else's). */
  myAlert: Omit<ItemAlert, "userId"> | null;
  costs: CostLineView[];
}

export interface CostLineView {
  id: string;
  kind: CostKind;
  paidOn: ISODate;
  label: string;
  cents: Cents;
  receipt: { id: string; fileName: string; contentType: string } | null;
}

/** How many days of prices each item carries to the page (its chart). */
const MARKET_DAYS = 90;

export interface CollectionView {
  id: string;
  name: string;
  visibility: "personal" | "shared";
  canEdit: boolean;
  isOwner: boolean;
  isHidden: boolean;
  balanceCents: Cents;
  totals: CollectionTotals;
  items: CollectionItemView[];
}

export const collectionAccountsOf = (accounts: AccessibleAccount[]) => accounts.filter((a) => isCollectionAccount(a));

/** An item and the person's access level on its collection, or null when they can't see it (or it doesn't exist). */
export async function collectionItemAccess(auth: AuthContext, itemId: string) {
  const [item] = await db
    .select()
    .from(collectionItems)
    .where(and(eq(collectionItems.id, itemId), eq(collectionItems.householdId, auth.user.householdId)));
  if (!item) return null;
  const access = await getAccountAccess(auth, item.accountId);
  if (!access || !isCollectionAccount(access.account) || access.account.mergedIntoId) return null;
  return { item, accessLevel: access.accessLevel, archived: access.account.isArchived };
}

/** Linked transactions the viewer may see, with their account name and receipts. */
async function linkedTransactions(auth: AuthContext, ids: string[]): Promise<Map<string, LinkedTransaction>> {
  const out = new Map<string, LinkedTransaction>();
  if (!ids.length) return out;
  const rows = await db
    .select({ id: transactions.id, date: transactions.date, amountCents: transactions.amountCents, payee: transactions.payee, accountName: sql<string>`coalesce(${accounts.customName}, ${accounts.name})` })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        inArray(transactions.id, ids),
        eq(transactions.householdId, auth.user.householdId),
        inArray(transactions.accountId, accessibleAccountIdsQuery(auth, "all", { includeArchived: true, includeMerged: true })),
      ),
    );
  const receipts = rows.length
    ? await db
        .select({ id: transactionReceipts.id, transactionId: transactionReceipts.transactionId, fileName: transactionReceipts.fileName, contentType: transactionReceipts.contentType })
        .from(transactionReceipts)
        .where(inArray(transactionReceipts.transactionId, rows.map((r) => r.id)))
        .orderBy(asc(transactionReceipts.createdAt))
    : [];
  for (const r of rows) {
    out.set(r.id, {
      visible: true,
      ...r,
      receipts: receipts.filter((x) => x.transactionId === r.id).map(({ id, fileName, contentType }) => ({ id, fileName, contentType })),
    });
  }
  for (const id of ids) if (!out.has(id)) out.set(id, { visible: false });
  return out;
}

/** The viewer's collections in the scope (not archived), each with its items, newest purchase first. */
export async function getCollections(auth: AuthContext, scope: Scope, today: ISODate): Promise<CollectionView[]> {
  const accts = collectionAccountsOf(await listAccessibleAccounts(auth, scope));
  if (!accts.length) return [];
  const rows = await db
    .select()
    .from(collectionItems)
    .where(inArray(collectionItems.accountId, accts.map((a) => a.id)))
    .orderBy(desc(collectionItems.boughtOn), asc(collectionItems.name), asc(collectionItems.id));
  const photos = rows.length
    ? await db
        .select({ id: collectionPhotos.id, itemId: collectionPhotos.itemId, fileName: collectionPhotos.fileName })
        .from(collectionPhotos)
        .where(inArray(collectionPhotos.itemId, rows.map((r) => r.id)))
        .orderBy(asc(collectionPhotos.createdAt))
    : [];
  const txIds = [...new Set(rows.flatMap((r) => [r.purchaseTransactionId, r.saleTransactionId]).filter((x): x is string => !!x))];
  const linked = await linkedTransactions(auth, txIds);
  const costs = await costLines(rows.map((r) => r.id));
  const day = priceDay();
  const priced = rows.filter((r) => r.pricing);
  const prices = await priceHistory(db, priced.map((r) => priceKey(r.pricing!.pricing)), addDays(day, -MARKET_DAYS));
  const marketOf = (state: ItemPricingState | null): CollectionItemView["market"] => {
    if (!state) return null;
    const hist = prices.get(priceKeyString(priceKey(state.pricing)));
    if (!hist?.length) return null;
    const history = hist.map((h) => ({ day: h.day, cents: unitFrom(state.pricing, h.usdCents) })).reverse();
    const last = history[history.length - 1];
    return { per: last.cents, day: last.day, stale: last.day < addDays(day, -PRICE_STALE_DAYS), history };
  };

  return accts.map((a) => {
    const items: CollectionItemView[] = rows
      .filter((r) => r.accountId === a.id)
      .map((r) => {
        const facts = itemFacts(r);
        const value = valueOn(facts, today);
        const basis = costBasis(facts);
        return {
          ...facts,
          id: r.id,
          accountId: r.accountId,
          kind: r.kind,
          name: r.name,
          setName: r.setName,
          number: r.number,
          grade: r.grade,
          grader: (r.grader as Grader | null) ?? null,
          certNumber: r.certNumber,
          notes: r.notes,
          basis,
          value,
          gain: facts.soldOn ? (saleGain(facts) ?? 0) : value - basis,
          longTerm: facts.soldOn ? heldOverAYear(facts.boughtOn, facts.soldOn) : null,
          photos: photos.filter((p) => p.itemId === r.id).map(({ id, fileName }) => ({ id, fileName })),
          purchase: r.purchaseTransactionId ? (linked.get(r.purchaseTransactionId) ?? { visible: false }) : null,
          sale: r.saleTransactionId ? (linked.get(r.saleTransactionId) ?? { visible: false }) : null,
          pricing: r.pricing ?? null,
          market: marketOf(r.pricing ?? null),
          myAlert: ownAlert(r.alerts, auth.user.id),
          costs: costs.get(r.id) ?? [],
        };
      });
    return {
      id: a.id,
      name: a.name,
      visibility: a.visibility,
      canEdit: a.accessLevel !== "viewer",
      isOwner: a.accessLevel === "owner",
      isHidden: a.isHidden,
      balanceCents: a.currentBalanceCents,
      totals: collectionTotals(items, today),
      items,
    };
  });
}

export interface SoldCollectible {
  collection: string;
  kind: CollectibleKind;
  name: string;
  setName: string | null;
  number: string | null;
  grade: string | null;
  quantity: number;
  boughtOn: ISODate;
}

export interface CollectiblesSold {
  year: number;
  rows: SoldRow<SoldCollectible>[];
  short: SaleTotals;
  long: SaleTotals;
  all: SaleTotals;
}

/** The person's own alert among an item's alerts. */
function ownAlert(alerts: ItemAlert[] | null | undefined, userId: string): Omit<ItemAlert, "userId"> | null {
  const a = (alerts ?? []).find((x) => x.userId === userId);
  return a ? { above: a.above, below: a.below, setOn: a.setOn } : null;
}

/** Cost lines of these items, oldest first, with their receipts. */
async function costLines(itemIds: string[]): Promise<Map<string, CostLineView[]>> {
  const out = new Map<string, CostLineView[]>();
  if (!itemIds.length) return out;
  const rows = await db
    .select({
      id: collectionCosts.id,
      itemId: collectionCosts.itemId,
      kind: collectionCosts.kind,
      paidOn: collectionCosts.paidOn,
      label: collectionCosts.label,
      cents: collectionCosts.cents,
      receiptId: collectionReceipts.id,
      fileName: collectionReceipts.fileName,
      contentType: collectionReceipts.contentType,
    })
    .from(collectionCosts)
    .leftJoin(collectionReceipts, eq(collectionReceipts.id, collectionCosts.receiptId))
    .where(inArray(collectionCosts.itemId, itemIds))
    .orderBy(asc(collectionCosts.paidOn), asc(collectionCosts.createdAt), asc(collectionCosts.id));
  for (const r of rows) {
    const line: CostLineView = {
      id: r.id,
      kind: r.kind as CostKind,
      paidOn: r.paidOn,
      label: r.label,
      cents: r.cents,
      receipt: r.receiptId ? { id: r.receiptId, fileName: r.fileName!, contentType: r.contentType! } : null,
    };
    out.set(r.itemId, [...(out.get(r.itemId) ?? []), line]);
  }
  return out;
}

/** A collection receipt and the viewer's access level on its collection, or null when they can't see it. */
export async function collectionReceiptAccess(auth: AuthContext, receiptId: string) {
  const [receipt] = await db
    .select()
    .from(collectionReceipts)
    .where(and(eq(collectionReceipts.id, receiptId), eq(collectionReceipts.householdId, auth.user.householdId)));
  if (!receipt) return null;
  const access = await getAccountAccess(auth, receipt.accountId);
  if (!access || !isCollectionAccount(access.account) || access.account.mergedIntoId) return null;
  return { receipt, accessLevel: access.accessLevel };
}

export interface PriceAlertCheck {
  itemId: string;
  accountId: string;
  collection: string;
  name: string;
  label: string;
  alert: ItemAlert;
  older: { day: ISODate; cents: Cents } | null;
  newer: { day: ISODate; cents: Cents } | null;
}

/**
 * The person's own price alerts on held items of collections they can see (not archived), each with the two newest
 * stored prices of one (within the last two weeks), for the daily routine.
 */
export async function getPriceAlerts(auth: AuthContext): Promise<PriceAlertCheck[]> {
  const accts = collectionAccountsOf(await listAccessibleAccounts(auth, "all"));
  if (!accts.length) return [];
  const names = new Map(accts.map((a) => [a.id, a.name]));
  const rows = await db
    .select({ id: collectionItems.id, accountId: collectionItems.accountId, name: collectionItems.name, pricing: collectionItems.pricing, alerts: collectionItems.alerts })
    .from(collectionItems)
    .where(
      and(
        inArray(collectionItems.accountId, [...names.keys()]),
        isNull(collectionItems.soldOn),
        isNotNull(collectionItems.pricing),
        sql`${collectionItems.alerts} @> ${JSON.stringify([{ userId: auth.user.id }])}::jsonb`,
      ),
    )
    .orderBy(asc(collectionItems.id));
  const prices = await priceHistory(db, rows.map((r) => priceKey(r.pricing!.pricing)), addDays(priceDay(), -14));
  return rows.flatMap((r) => {
    const alert = (r.alerts ?? []).find((a) => a.userId === auth.user.id);
    if (!alert || !r.pricing) return [];
    const p = r.pricing.pricing;
    const hist = prices.get(priceKeyString(priceKey(p))) ?? [];
    const point = (h: (typeof hist)[number] | undefined) => (h ? { day: h.day, cents: unitFrom(p, h.usdCents) } : null);
    const label = p.source === "metal" ? `${p.weight} ${p.unit} of ${p.metal}` : p.label;
    return [{ itemId: r.id, accountId: r.accountId, collection: names.get(r.accountId) ?? "", name: r.name, label, alert, older: point(hist[1]), newer: point(hist[0]) }];
  });
}

/** Items sold in `year` in the scope's collections, archived ones included (as Taxes reads every account). */
export async function getCollectiblesSold(auth: AuthContext, scope: Scope, year: number): Promise<CollectiblesSold> {
  const accts = collectionAccountsOf(await listAccessibleAccounts(auth, scope, { includeArchived: true }));
  const names = new Map(accts.map((a) => [a.id, a.name]));
  const rows = accts.length
    ? await db
        .select()
        .from(collectionItems)
        .where(
          and(
            inArray(collectionItems.accountId, [...names.keys()]),
            gte(collectionItems.soldOn, `${year}-01-01`),
            lte(collectionItems.soldOn, `${year}-12-31`),
          ),
        )
    : [];
  const items = rows.map((r) => ({
    ...itemFacts(r),
    collection: names.get(r.accountId) ?? "",
    kind: r.kind,
    name: r.name,
    setName: r.setName,
    number: r.number,
    grade: r.grade,
  }));
  const sold = soldInYear(items, year);
  return { year, ...sold };
}

export interface LinkChoice {
  id: string;
  date: ISODate;
  amountCents: Cents;
  payee: string;
  accountName: string;
}

/**
 * Transactions to link a purchase (money out) or a sale (money in) to: the viewer's own accounts ("all" scope), within
 * 30 days of `date`, the closest amounts first. At most 20.
 */
export async function collectionLinkChoices(auth: AuthContext, input: { date: ISODate; cents: Cents; direction: "out" | "in" }): Promise<LinkChoice[]> {
  const target = input.direction === "out" ? -Math.abs(input.cents) : Math.abs(input.cents);
  return db
    .select({ id: transactions.id, date: transactions.date, amountCents: transactions.amountCents, payee: transactions.payee, accountName: sql<string>`coalesce(${accounts.customName}, ${accounts.name})` })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(transactions.householdId, auth.user.householdId),
        inArray(transactions.accountId, accessibleAccountIdsQuery(auth, "all")),
        gte(transactions.date, addDays(input.date, -30)),
        lte(transactions.date, addDays(input.date, 30)),
        input.direction === "out" ? sql`${transactions.amountCents} < 0` : sql`${transactions.amountCents} > 0`,
        // Money moving between the household's own accounts is never what an item cost or sold for.
        eq(transactions.isTransfer, false),
      ),
    )
    .orderBy(sql`abs(${transactions.amountCents} - ${target})`, sql`abs(${transactions.date} - ${input.date}::date)`, asc(transactions.id))
    .limit(20);
}

/**
 * "Export my data": the items of the exported collections (`accountIds`, the caller's accessible accounts) with their
 * photos' names, cost lines (receipts by name) and the caller's own price alert. A linked transaction keeps its id only
 * when that transaction is in the export too.
 */
export async function collectionsForExport(accountIds: Set<string>, exportedTransactionIds: Set<string>, userId: string) {
  const ids = [...accountIds];
  if (!ids.length) return [];
  const items = await db
    .select()
    .from(collectionItems)
    .where(inArray(collectionItems.accountId, ids))
    .orderBy(asc(collectionItems.boughtOn), asc(collectionItems.createdAt));
  if (!items.length) return [];
  const photos = await db
    .select({ itemId: collectionPhotos.itemId, fileName: collectionPhotos.fileName, sizeBytes: collectionPhotos.sizeBytes, addedAt: collectionPhotos.createdAt })
    .from(collectionPhotos)
    .where(inArray(collectionPhotos.itemId, items.map((i) => i.id)))
    .orderBy(asc(collectionPhotos.createdAt));
  const photosOf = new Map<string, Omit<(typeof photos)[number], "itemId">[]>();
  for (const { itemId, ...p } of photos) photosOf.set(itemId, [...(photosOf.get(itemId) ?? []), p]);
  const costs = await costLines(items.map((i) => i.id));
  const linked = (id: string | null) => (id && exportedTransactionIds.has(id) ? id : null);
  return items.map((i) => ({
    accountId: i.accountId,
    kind: i.kind,
    name: i.name,
    setName: i.setName,
    number: i.number,
    grade: i.grade,
    grader: i.grader,
    certNumber: i.certNumber,
    quantity: i.quantity,
    boughtOn: i.boughtOn,
    costCents: i.costCents,
    otherCostsCents: i.otherCostsCents,
    values: i.values ?? [],
    purchaseTransactionId: linked(i.purchaseTransactionId),
    soldOn: i.soldOn,
    salePriceCents: i.salePriceCents,
    sellingCostsCents: i.sellingCostsCents,
    saleTransactionId: linked(i.saleTransactionId),
    notes: i.notes,
    pricing: i.pricing ?? null,
    priceAlert: ownAlert(i.alerts, userId),
    costs: (costs.get(i.id) ?? []).map((c) => ({ kind: c.kind, paidOn: c.paidOn, label: c.label, cents: c.cents, receipt: c.receipt?.fileName ?? null })),
    photos: photosOf.get(i.id) ?? [],
  }));
}

/** What the page may offer for finding an item: a PSA cert lookup (a key is saved) and reading card photos (opt-in AI). */
export interface ScanOptions {
  psa: boolean;
  aiPhotos: boolean;
}

export async function scanOptions(householdId: string): Promise<ScanOptions> {
  const [[psa], [ai]] = await Promise.all([
    db.select({ token: collectionSettings.encryptedPsaToken }).from(collectionSettings).where(eq(collectionSettings.householdId, householdId)),
    db
      .select({ enabled: aiSettings.enabled, identifyCards: aiSettings.identifyCards, baseUrl: aiSettings.baseUrl, model: aiSettings.model })
      .from(aiSettings)
      .where(eq(aiSettings.householdId, householdId)),
  ]);
  return { psa: !!psa?.token, aiPhotos: !!(ai?.enabled && ai.identifyCards && ai.baseUrl && ai.model) };
}
