"use server";

import { randomUUID } from "node:crypto";
import { and, asc, count, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cardPhotoConfig, CARD_PHOTO_ERROR_TEXT, CardPhotoError, identifyCardPhoto } from "@/lib/ai/card-photo";
import {
  AuthorizationError,
  getAccountAccess,
  getHousehold,
  inactiveReason,
  isAdmin,
  recheckActiveAccounts,
  requireAccountAccess,
  requireSession,
  requireTransactionAccess,
  type AuthContext,
} from "@/lib/auth/dal";
import { encryptString } from "@/lib/crypto";
import { todayISO, type ISODate } from "@/lib/dates";
import { db, type Tx } from "@/lib/db";
import { lockAccounts } from "@/lib/finance/entry-balance";
import { accountMembers, accounts, collectionCosts, collectionItems, collectionPhotos, collectionSettings } from "@/lib/db/schema";
import { collectionLinkChoices, type LinkChoice } from "@/lib/data/collections";
import { itemFacts, rebuildCollectionBalance } from "@/lib/finance/collection-balance";
import {
  alertInputSchema,
  CARD_SOURCES,
  cardUnitCents,
  fineOunceMicro,
  marketValues,
  parsePurity,
  priceKey,
  priceKeyString,
  pricingInputSchema,
  PricingInputError,
  variantLabel,
  type CardSource,
  type ItemAlert,
  type ItemPricing,
  type ItemPricingState,
  type PricingInput,
} from "@/lib/finance/collectible-prices";
import { cardQueryProblem, normalizeCert, normalizeSetCode, type AiCardGuess, type CertDetails } from "@/lib/finance/card-scan";
import { rankCardHits } from "@/lib/finance/card-text";
import {
  checkDay,
  COLLECTION_LIMITS,
  CollectionInputError,
  costInputSchema,
  GRADER_LABELS,
  GRADERS,
  isCollectionAccount,
  ITEM_CHANGED,
  itemChanged,
  itemInputSchema,
  itemShown,
  itemShownSchema,
  normalizeValues,
  parseItemMoney,
  saleInputSchema,
  splitItem,
  sumLines,
  valueOn,
  type CostInput,
  type CostKind,
  type ItemInput,
  type ItemShown,
  type ItemValue,
  type SaleInput,
} from "@/lib/finance/collections";
import { CardPriceError, fetchCard, findCards, findCardsFromPhoto, storeCardPrices, type CardHit } from "@/lib/market/card-prices";
import { lookupPsaCert, PsaError, psaTokenAad } from "@/lib/market/psa";
import { latestPrices, priceDay } from "@/lib/market/collectible-history";
import { ensureMarketQuotes, eurUsdRate, storeMetalPrices } from "@/lib/market/collectibles";
import { removeUnusedCollectionReceipts } from "@/lib/receipts/collection-receipts";
import { ensureSharedMembership } from "@/lib/finance/sharing";
import { getOrCreateManualConnection } from "@/lib/providers/manual/connection";
import { sniffReceiptType, stripJpegMetadata } from "@/lib/receipts/format";
import { removeReceiptFile } from "@/lib/receipts/store";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

function done() {
  revalidatePath("/investments/collections");
  revalidatePath("/accounts");
  revalidatePath("/overview");
  revalidatePath("/taxes");
}

async function householdToday(auth: AuthContext): Promise<ISODate> {
  return todayISO((await getHousehold(auth.user.householdId)).timezone);
}

/** Typed-input problems become messages for the person. */
function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CollectionInputError || err instanceof PricingInputError) throw new UserFacingError(err.message);
    throw err;
  }
}

/** A price service's trouble as a message (its kind, never its own text). */
async function priced<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CardPriceError) throw new UserFacingError(err.message);
    throw err;
  }
}

/** Card lookups per person: 30 in 10 minutes (the catalogs are free; this keeps a stuck tab from hammering them). */
const LOOKUPS = { max: 30, windowMs: 10 * 60 * 1000 };
const lookups = new Map<string, number[]>();
function countLookup(userId: string) {
  const now = Date.now();
  const recent = (lookups.get(userId) ?? []).filter((t) => now - t < LOOKUPS.windowMs);
  if (recent.length >= LOOKUPS.max) throw new UserFacingError("That's a lot of lookups. Try again in a few minutes.");
  recent.push(now);
  lookups.set(userId, recent);
  if (lookups.size > 1000) for (const [k, v] of lookups) if (!v.some((t) => now - t < LOOKUPS.windowMs)) lookups.delete(k);
}

/** A collection the person may use at `min`; anyone else gets "Unknown collection.", whatever exists. */
async function collectionFor(auth: AuthContext, accountId: string, min: "viewer" | "editor") {
  let res;
  try {
    res = await requireAccountAccess(auth, accountId, min);
  } catch (err) {
    if (err instanceof AuthorizationError) throw new UserFacingError("Unknown collection.");
    throw err;
  }
  const reason = inactiveReason(res.account);
  if (!isCollectionAccount(res.account) || res.account.provider !== "manual" || reason === "merged") throw new UserFacingError("Unknown collection.");
  if (min === "editor" && reason === "archived") throw new UserFacingError("That collection is archived. Restore it on Accounts first.");
  return res.account;
}

const COLLECTION_TEXT = { archived: "That collection is archived. Restore it on Accounts first.", merged: "Unknown collection." };

/**
 * Inside a collection write: its account locked (its balance is rewritten at the end) and still taking writes.
 * The account before the items, as the daily price job does, so the two never wait on each other in a circle.
 */
async function lockActiveCollection(tx: Tx, accountId: string) {
  await lockAccounts(tx, [accountId]);
  await recheckActiveAccounts(tx, [accountId], COLLECTION_TEXT);
}

/** The item as it is now, locked, once its collection is (`lockActiveCollection`): what a change is worked out from. */
async function lockedItem(tx: Tx, itemId: string) {
  const [row] = await tx.select().from(collectionItems).where(eq(collectionItems.id, itemId)).for("update");
  if (!row) throw new UserFacingError("That item was removed meanwhile.");
  return row;
}

async function itemFor(auth: AuthContext, itemId: string, min: "viewer" | "editor") {
  const [item] = await db
    .select()
    .from(collectionItems)
    .where(and(eq(collectionItems.id, itemId), eq(collectionItems.householdId, auth.user.householdId)));
  if (!item) throw new UserFacingError("Unknown item.");
  try {
    await collectionFor(auth, item.accountId, min);
  } catch (err) {
    if (err instanceof UserFacingError && err.message === "Unknown collection.") throw new UserFacingError("Unknown item.");
    throw err;
  }
  return item;
}

/** The collection a lookup is for: an item's (editor access), or the collection itself when adding one. */
async function editorCollection(auth: AuthContext, d: { itemId?: string; accountId?: string }): Promise<string> {
  if (d.itemId) return (await itemFor(auth, d.itemId, "editor")).accountId;
  if (d.accountId) return (await collectionFor(auth, d.accountId, "editor")).id;
  throw new UserFacingError("Unknown collection.");
}

const collectionSchema = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(80),
  visibility: z.enum(["personal", "shared"]),
});

/** A new collection: a manual other-asset account marked as one, worth nothing until items are added. */
export async function createCollectionAction(input: z.input<typeof collectionSchema>, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const d = collectionSchema.parse(input);
    const conn = await getOrCreateManualConnection(auth.user);
    const today = await householdToday(auth);
    const currency = (await getHousehold(auth.user.householdId)).baseCurrency;
    const id = await db.transaction(async (tx) => {
      const [acct] = await tx
        .insert(accounts)
        .values({
          householdId: auth.user.householdId,
          connectionId: conn.id,
          provider: "manual",
          externalId: `manual:${randomUUID()}`,
          createdByUserId: auth.user.id,
          name: d.name,
          accountClass: "other_asset",
          currency,
          currentBalanceCents: 0,
          balanceUpdatedAt: new Date(),
          visibility: d.visibility,
          metadata: { collection: true },
        })
        .returning({ id: accounts.id });
      await tx.insert(accountMembers).values({ accountId: acct.id, userId: auth.user.id, accessLevel: "owner" });
      if (d.visibility === "shared") await ensureSharedMembership(tx, acct.id, auth.user.householdId);
      await rebuildCollectionBalance(tx, acct.id, today);
      return acct.id;
    });
    done();
    return { id };
  });
}

const saveSchema = itemInputSchema.extend({ id: z.uuid().optional(), accountId: z.uuid(), shown: itemShownSchema.optional() });

/**
 * Add an item, or change one (editor access on its collection). A typed worth that differs is today's value. `shown` is what the
 * form began with: refused when the item says something else by now.
 */
export async function saveCollectionItemAction(input: ItemInput & { id?: string; accountId: string; shown?: ItemShown }, saveId?: string) {
  return runSave(input?.id ? undefined : saveId, input, async () => {
    const auth = await requireSession();
    const d = saveSchema.parse(input);
    const today = await householdToday(auth);
    const existing = d.id ? await itemFor(auth, d.id, "editor") : null;
    if (existing && existing.accountId !== d.accountId) throw new UserFacingError("Unknown item.");
    await collectionFor(auth, d.accountId, "editor");
    const { boughtOn, costCents, otherCostsCents, worth } = checked(() => ({
      boughtOn: checkDay(d.boughtOn, "Bought", today),
      costCents: parseItemMoney(d.cost, "Cost") ?? 0,
      otherCostsCents: parseItemMoney(d.otherCosts, "Other costs") ?? 0,
      worth: parseItemMoney(d.worth, "Worth today", null),
    }));
    const grader = d.grader || null;
    const certNumber = checked(() => normalizeCert(d.cert));
    if (certNumber && !grader) throw new UserFacingError("Pick who graded it, or clear the cert number.");
    if (certNumber && d.quantity !== 1) throw new UserFacingError("A slab with a cert number is one item: set the quantity to 1.");
    if (certNumber && grader && !existing?.soldOn) {
      // The same slab held twice, in a collection this person can see (others' collections stay unsaid).
      const twins = await db
        .select({ accountId: collectionItems.accountId, name: collectionItems.name })
        .from(collectionItems)
        .where(
          and(
            eq(collectionItems.householdId, auth.user.householdId),
            eq(collectionItems.grader, grader),
            eq(collectionItems.certNumber, certNumber),
            isNull(collectionItems.soldOn),
            existing ? ne(collectionItems.id, existing.id) : undefined,
          ),
        );
      for (const t of twins) {
        const access = await getAccountAccess(auth, t.accountId);
        if (access && isCollectionAccount(access.account)) throw new UserFacingError(`${GRADER_LABELS[grader]} cert ${certNumber} is already in your collections: ${t.name}.`);
      }
    }

    const id = await db.transaction(async (tx) => {
      await lockActiveCollection(tx, d.accountId);
      const now = existing ? await lockedItem(tx, existing.id) : null;
      const lines = now ? await tx.select({ kind: collectionCosts.kind, cents: collectionCosts.cents }).from(collectionCosts).where(eq(collectionCosts.itemId, now.id)) : [];
      const hasOtherLines = lines.some((l) => l.kind === "other");
      if (now && d.shown && itemChanged(d.shown, itemShown(now, hasOtherLines))) throw new UserFacingError(ITEM_CHANGED);
      const soldOn = now?.soldOn ?? null;
      if (soldOn && boughtOn > soldOn) throw new UserFacingError("It was sold before that date.");
      const following = !!now?.pricing?.follow;
      let values: ItemValue[] = normalizeValues(now?.values ?? [], boughtOn, soldOn);
      if (worth !== null && !soldOn && !following) {
        const facts = { quantity: d.quantity, boughtOn, costCents, otherCostsCents, values, soldOn: null, salePriceCents: null, sellingCostsCents: null };
        if (worth !== valueOn(facts, today)) values = normalizeValues([...values, { on: today, cents: worth }], boughtOn, null);
      }
      if (values.length > COLLECTION_LIMITS.values) values = values.slice(-COLLECTION_LIMITS.values);
      const fields = {
        kind: d.kind,
        name: d.name,
        setName: d.setName || null,
        number: d.number || null,
        grade: d.grade || null,
        grader,
        certNumber,
        quantity: d.quantity,
        boughtOn,
        costCents,
        otherCostsCents,
        values,
        notes: d.notes || null,
        updatedAt: new Date(),
      };
      let id = now?.id;
      if (now) {
        // Its cost lines, when it has any, are its other costs; a followed worth moves with a new quantity at once.
        if (hasOtherLines) fields.otherCostsCents = sumLines(lines as { kind: CostKind; cents: number }[], "other");
        if (following && !soldOn && now.pricing) {
          const latest = (await latestPrices(tx, [priceKey(now.pricing.pricing)])).get(priceKeyString(priceKey(now.pricing.pricing))) ?? null;
          const facts = { quantity: d.quantity, boughtOn, costCents, otherCostsCents: fields.otherCostsCents, values, soldOn: null, salePriceCents: null, sellingCostsCents: null };
          fields.values = marketValues(facts, now.pricing.pricing, latest, today) ?? values;
        }
        await tx.update(collectionItems).set(fields).where(eq(collectionItems.id, now.id));
      } else {
        const [{ n }] = await tx.select({ n: count() }).from(collectionItems).where(eq(collectionItems.accountId, d.accountId));
        if (n >= COLLECTION_LIMITS.items) throw new UserFacingError(`A collection can hold ${COLLECTION_LIMITS.items.toLocaleString("en-US")} items at most.`);
        const [row] = await tx
          .insert(collectionItems)
          .values({ ...fields, householdId: auth.user.householdId, accountId: d.accountId, createdByUserId: auth.user.id })
          .returning({ id: collectionItems.id });
        id = row.id;
      }
      await rebuildCollectionBalance(tx, d.accountId, today);
      return id!;
    });
    done();
    return { id };
  });
}

/** Remove an item and its photos (editor access). */
export async function deleteCollectionItemAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { id } = z.object({ id: z.uuid() }).parse(input);
    const item = await itemFor(auth, id, "editor");
    const today = await householdToday(auth);
    const photos = await db.select({ id: collectionPhotos.id }).from(collectionPhotos).where(eq(collectionPhotos.itemId, item.id));
    const receipts = await db.select({ id: collectionCosts.receiptId }).from(collectionCosts).where(eq(collectionCosts.itemId, item.id));
    await db.transaction(async (tx) => {
      await lockActiveCollection(tx, item.accountId);
      await tx.delete(collectionItems).where(eq(collectionItems.id, item.id));
      await rebuildCollectionBalance(tx, item.accountId, today);
    });
    for (const p of photos) await removeReceiptFile(item.householdId, p.id);
    await removeUnusedCollectionReceipts(item.householdId, receipts.map((r) => r.id));
    done();
    return null;
  });
}

/**
 * Record a sale. Selling part of the quantity splits the item first: the sold part becomes its own item with its
 * share of the cost, other costs and values (to the cent), and the rest keeps the photos.
 */
export async function sellCollectionItemAction(input: SaleInput & { id: string }, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const d = saleInputSchema.extend({ id: z.uuid() }).parse(input);
    const { id: itemId, accountId } = await itemFor(auth, d.id, "editor");
    const today = await householdToday(auth);
    const { soldOn, price, sellingCosts } = checked(() => ({
      soldOn: checkDay(d.soldOn, "Sold", today),
      price: parseItemMoney(d.price, "Sale price", null),
      sellingCosts: parseItemMoney(d.sellingCosts, "Selling costs") ?? 0,
    }));
    if (price === null) throw new UserFacingError("Enter what it sold for.");

    const sale = { soldOn, salePriceCents: price, sellingCostsCents: sellingCosts, updatedAt: new Date() };
    const id = await db.transaction(async (tx) => {
      await lockActiveCollection(tx, accountId);
      // Asked of the item as it is now: somebody else may have sold some of it a moment ago.
      const item = await lockedItem(tx, itemId);
      if (item.soldOn) throw new UserFacingError("It's already marked as sold.");
      if (soldOn < item.boughtOn) throw new UserFacingError("It can't be sold before it was bought.");
      if (d.quantity > item.quantity) throw new UserFacingError(item.quantity === 1 ? "There is only 1 of it left." : `There are only ${item.quantity} of it.`);
      if (d.quantity === item.quantity) {
        await tx
          .update(collectionItems)
          .set({ ...sale, values: normalizeValues(item.values ?? [], item.boughtOn, soldOn) })
          .where(eq(collectionItems.id, item.id));
        await rebuildCollectionBalance(tx, item.accountId, today);
        return item.id;
      }
      const lines = await tx
        .select()
        .from(collectionCosts)
        .where(and(eq(collectionCosts.itemId, item.id), eq(collectionCosts.kind, "other")))
        .orderBy(asc(collectionCosts.paidOn), asc(collectionCosts.id));
      const { part, rest, lines: shares } = splitItem(itemFacts(item), d.quantity, lines);
      await tx
        .update(collectionItems)
        .set({ quantity: rest.quantity, costCents: rest.costCents, otherCostsCents: rest.otherCostsCents, values: rest.values, updatedAt: new Date() })
        .where(eq(collectionItems.id, item.id));
      const kept = new Map(shares.rest.map((l) => [l.id, l.cents]));
      for (const l of lines) {
        if (!kept.has(l.id)) await tx.delete(collectionCosts).where(eq(collectionCosts.id, l.id));
        else if (kept.get(l.id) !== l.cents) await tx.update(collectionCosts).set({ cents: kept.get(l.id)!, updatedAt: new Date() }).where(eq(collectionCosts.id, l.id));
      }
      const [row] = await tx
        .insert(collectionItems)
        .values({
          householdId: item.householdId,
          accountId: item.accountId,
          kind: item.kind,
          name: item.name,
          setName: item.setName,
          number: item.number,
          grade: item.grade,
          grader: item.grader,
          quantity: part.quantity,
          boughtOn: item.boughtOn,
          costCents: part.costCents,
          otherCostsCents: part.otherCostsCents,
          purchaseTransactionId: item.purchaseTransactionId,
          values: normalizeValues(part.values, item.boughtOn, soldOn),
          notes: item.notes,
          pricing: item.pricing,
          createdByUserId: auth.user.id,
          ...sale,
        })
        .returning({ id: collectionItems.id });
      for (const l of shares.part) {
        await tx.insert(collectionCosts).values({
          householdId: l.householdId,
          itemId: row.id,
          kind: l.kind,
          paidOn: l.paidOn,
          label: l.label,
          cents: l.cents,
          receiptId: l.receiptId,
          createdByUserId: l.createdByUserId,
        });
      }
      await rebuildCollectionBalance(tx, item.accountId, today);
      return row.id;
    });
    done();
    return { id };
  });
}

/** Take a sale back (it counts as held again). A split stays split. */
export async function unsellCollectionItemAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { id } = z.object({ id: z.uuid() }).parse(input);
    const item = await itemFor(auth, id, "editor");
    if (!item.soldOn) return null;
    const today = await householdToday(auth);
    const removed = await db.transaction(async (tx) => {
      await lockActiveCollection(tx, item.accountId);
      const gone = await tx
        .delete(collectionCosts)
        .where(and(eq(collectionCosts.itemId, item.id), eq(collectionCosts.kind, "selling")))
        .returning({ receiptId: collectionCosts.receiptId });
      await tx
        .update(collectionItems)
        .set({ soldOn: null, salePriceCents: null, sellingCostsCents: null, saleTransactionId: null, updatedAt: new Date() })
        .where(eq(collectionItems.id, item.id));
      await rebuildCollectionBalance(tx, item.accountId, today);
      return gone;
    });
    await removeUnusedCollectionReceipts(item.householdId, removed.map((r) => r.receiptId));
    done();
    return null;
  });
}

const linkSchema = z.object({ id: z.uuid(), which: z.enum(["purchase", "sale"]), transactionId: z.uuid().nullable() });

/** Link the purchase (money out) or the sale's deposit (money in) to a transaction the person can see. */
export async function linkCollectionTransactionAction(input: z.input<typeof linkSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = linkSchema.parse(input);
    const item = await itemFor(auth, d.id, "editor");
    if (d.which === "sale" && !item.soldOn) throw new UserFacingError("Mark it as sold first.");
    if (d.transactionId) {
      let amount: number;
      try {
        const { transaction } = await requireTransactionAccess(auth, d.transactionId, "viewer");
        if (transaction.isTransfer) throw new UserFacingError("That's money moving between your own accounts, not a purchase or sale.");
        amount = transaction.amountCents;
      } catch (err) {
        if (err instanceof AuthorizationError) throw new UserFacingError("Unknown transaction.");
        throw err;
      }
      if (d.which === "purchase" && amount >= 0) throw new UserFacingError("A purchase links to money going out.");
      if (d.which === "sale" && amount <= 0) throw new UserFacingError("A sale links to money coming in.");
    }
    const set = d.which === "purchase" ? { purchaseTransactionId: d.transactionId } : { saleTransactionId: d.transactionId };
    const linked = await db
      .update(collectionItems)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(collectionItems.id, item.id), d.which === "sale" ? isNotNull(collectionItems.soldOn) : undefined))
      .returning({ id: collectionItems.id });
    if (!linked.length) throw new UserFacingError("Its sale was taken back, or it was removed, meanwhile.");
    done();
    return null;
  });
}

const choicesSchema = z.object({ id: z.uuid(), which: z.enum(["purchase", "sale"]) });

/** Transactions to link an item's purchase or sale to, from the person's own accounts, closest first. */
export async function loadCollectionLinkChoicesAction(input: z.input<typeof choicesSchema>) {
  return runAction(async (): Promise<LinkChoice[]> => {
    const auth = await requireSession();
    const d = choicesSchema.parse(input);
    const item = await itemFor(auth, d.id, "editor");
    if (d.which === "sale") {
      if (!item.soldOn) return [];
      return collectionLinkChoices(auth, { date: item.soldOn, cents: (item.salePriceCents ?? 0) - (item.sellingCostsCents ?? 0), direction: "in" });
    }
    return collectionLinkChoices(auth, { date: item.boughtOn, cents: item.costCents + item.otherCostsCents, direction: "out" });
  });
}

/** Remove one photo (editor access on its item's collection). */
export async function deleteCollectionPhotoAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { id } = z.object({ id: z.uuid() }).parse(input);
    const [photo] = await db
      .select()
      .from(collectionPhotos)
      .where(and(eq(collectionPhotos.id, id), eq(collectionPhotos.householdId, auth.user.householdId)));
    if (!photo) throw new UserFacingError("Unknown photo.");
    try {
      await itemFor(auth, photo.itemId, "editor");
    } catch (err) {
      if (err instanceof UserFacingError && err.message === "Unknown item.") throw new UserFacingError("Unknown photo.");
      throw err;
    }
    await db.delete(collectionPhotos).where(eq(collectionPhotos.id, photo.id));
    await removeReceiptFile(photo.householdId, photo.id);
    done();
    return null;
  });
}

// --- Market prices ----------------------------------------------------------------------------------------

const searchSchema = z.object({
  itemId: z.uuid().optional(),
  accountId: z.uuid().optional(),
  source: z.enum(CARD_SOURCES),
  name: z.string().trim().max(COLLECTION_LIMITS.name).default(""),
  number: z.string().trim().max(COLLECTION_LIMITS.number).default(""),
  setCode: z.string().trim().max(10).default(""),
});

/**
 * Find a card in a public catalog by its name, or by what's printed on it (number and set count, or set code and
 * number). Only what's typed is sent. Editor access on the item, or on the collection when adding one.
 */
export async function searchCardPricesAction(input: z.input<typeof searchSchema>) {
  return runAction(async (): Promise<CardHit[]> => {
    const auth = await requireSession();
    const d = searchSchema.parse(input);
    await editorCollection(auth, d);
    const problem = cardQueryProblem(d);
    if (problem) throw new UserFacingError(problem);
    countLookup(auth.user.id);
    return priced(() => findCards(d));
  });
}

export interface CardPrinting {
  variant: string;
  label: string;
  /** The price of one in dollars (Cardmarket's euros converted when that's all there is). */
  usdCents: number | null;
  fromEuros: boolean;
}

const printingsSchema = z.object({ itemId: z.uuid().optional(), accountId: z.uuid().optional(), source: z.enum(CARD_SOURCES), cardId: z.string().trim().min(1).max(80) });

/** A card's printings with today's prices (stored, so linking one needs no second lookup). */
export async function cardPrintingsAction(input: z.input<typeof printingsSchema>) {
  return runAction(async (): Promise<{ name: string; setName: string; number: string; printings: CardPrinting[] }> => {
    const auth = await requireSession();
    const d = printingsSchema.parse(input);
    await editorCollection(auth, d);
    countLookup(auth.user.id);
    const card = await priced(() => fetchCard(d.source, d.cardId));
    if (!card) throw new UserFacingError("That card isn't in the catalog any more.");
    await ensureMarketQuotes([], true);
    const rate = await eurUsdRate();
    await storeCardPrices(db, card, priceDay(), rate);
    const printings = Object.entries(card.prices).map(([variant, p]) => ({
      variant,
      label: variantLabel(d.source as CardSource, variant),
      usdCents: cardUnitCents(p, rate),
      fromEuros: !p.usdCents && !!cardUnitCents(p, rate),
    }));
    return { name: card.name, setName: card.setName, number: card.number, printings };
  });
}

// --- Scanning: a slab's cert, a card's photo -------------------------------------------------------------

const certLookupSchema = z.object({ accountId: z.uuid(), grader: z.enum(GRADERS), cert: z.string().max(40) });

/**
 * A graded slab's details from its cert number: PSA's, with the household's own key (only the number is sent; one of
 * the day's lookups). Other graders have no lookup to use. Editor access on the collection; nothing is saved.
 */
export async function lookupCertAction(input: z.input<typeof certLookupSchema>) {
  return runAction(async (): Promise<CertDetails> => {
    const auth = await requireSession();
    const d = certLookupSchema.parse(input);
    await collectionFor(auth, d.accountId, "editor");
    if (d.grader !== "psa") throw new UserFacingError(`${GRADER_LABELS[d.grader]} has no lookup Wyvern Money can use: check the cert on their own site and type the details.`);
    const cert = checked(() => normalizeCert(d.cert));
    if (!cert) throw new UserFacingError("Type the cert number from the label.");
    countLookup(auth.user.id);
    try {
      return await lookupPsaCert(auth.user.householdId, cert);
    } catch (err) {
      if (err instanceof PsaError) throw new UserFacingError(err.message);
      throw err;
    }
  });
}

/** A card photo as sent: JPEG, shrunk on the device (base64). */
const PHOTO_MAX_BYTES = 1_000_000;
const photoSchema = z.object({ accountId: z.uuid(), photo: z.string().max(Math.ceil((PHOTO_MAX_BYTES * 4) / 3) + 8) });

/**
 * Read a card photo with the household's AI (opt-in), then search the catalog with what it read. Only the photo goes
 * to the AI (its metadata stripped again here); it isn't kept. Editor access on the collection.
 */
export async function identifyCardPhotoAction(input: z.input<typeof photoSchema>) {
  return runAction(async (): Promise<{ guess: AiCardGuess; source: CardSource; hits: CardHit[] }> => {
    const auth = await requireSession();
    const d = photoSchema.parse(input);
    await collectionFor(auth, d.accountId, "editor");
    const cfg = await cardPhotoConfig(auth.user.householdId);
    if (!cfg) throw new UserFacingError(CARD_PHOTO_ERROR_TEXT.off);
    const bytes = new Uint8Array(Buffer.from(d.photo, "base64"));
    const jpeg = bytes.length <= PHOTO_MAX_BYTES && sniffReceiptType(bytes) === "image/jpeg" ? stripJpegMetadata(bytes) : null;
    if (!jpeg) throw new UserFacingError("That photo couldn't be read. Try another.");
    countLookup(auth.user.id);
    let guess: AiCardGuess;
    try {
      guess = await identifyCardPhoto(cfg, jpeg);
    } catch (err) {
      if (err instanceof CardPhotoError) throw new UserFacingError(err.message);
      throw err;
    }
    const source: CardSource = guess.game === "magic" ? "scryfall" : "tcgdex";
    const query = { source, name: guess.name, number: guess.number, setCode: guess.setCode };
    const hits = cardQueryProblem(query) ? [] : await priced(() => findCards(query));
    return { guess, source, hits };
  });
}

const readingSchema = z.object({
  accountId: z.uuid(),
  reading: z.object({
    source: z.enum(CARD_SOURCES).nullable(),
    name: z.string().trim().max(COLLECTION_LIMITS.name),
    words: z.array(z.string().trim().max(40)).max(12),
    number: z.string().trim().max(COLLECTION_LIMITS.number),
    setCode: z.string().trim().max(10),
  }),
});

/**
 * Search the catalog with what the device read off a card photo (the photo itself never leaves the browser; only the
 * name, number and set code as read are sent), the matches ordered by fit. Editor access on the collection.
 */
export async function findCardFromPhotoAction(input: z.input<typeof readingSchema>) {
  return runAction(async (): Promise<{ source: CardSource; hits: CardHit[]; best: boolean }> => {
    const auth = await requireSession();
    const { accountId, reading } = readingSchema.parse(input);
    await collectionFor(auth, accountId, "editor");
    const query = { ...reading, setCode: normalizeSetCode(reading.setCode) ?? "" };
    if (query.name.length < 2 && !query.number) return { source: query.source ?? "tcgdex", hits: [], best: false };
    countLookup(auth.user.id);
    const found = await priced(() => findCardsFromPhoto(query));
    const ranked = rankCardHits(found.hits, reading);
    return { source: found.source, hits: ranked.hits.slice(0, 20), best: ranked.best };
  });
}

const pricingSchema = z.object({ itemId: z.uuid(), pricing: pricingInputSchema.nullable(), follow: z.boolean() });

/**
 * Link an item to a market price (a card printing, or a metal by weight and purity), or unlink it. Editor access, not
 * sold. With `follow` its worth is the market's from today, and the daily job keeps it there. Alerts set on another
 * price are cleared.
 */
export async function setItemPricingAction(input: { itemId: string; pricing: PricingInput | null; follow: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = pricingSchema.parse(input);
    const item = await itemFor(auth, d.itemId, "editor");
    if (item.soldOn && d.pricing) throw new UserFacingError("It's sold: there's no price to follow.");
    if (d.pricing && (await getHousehold(auth.user.householdId)).baseCurrency !== "USD") {
      throw new UserFacingError("Market prices are in US dollars, so they're offered only for a household that counts in dollars.");
    }
    const today = await householdToday(auth);
    const day = priceDay();

    let pricing: ItemPricing | null = null;
    if (d.pricing?.source === "metal") {
      const p = d.pricing;
      const fine = checked(() => fineOunceMicro(p.weight, p.unit, parsePurity(p.purity)));
      pricing = { source: "metal", metal: p.metal, weight: p.weight.trim(), unit: p.unit, purity: p.purity.trim(), fineOzMicro: fine };
      await ensureMarketQuotes([p.metal], false);
      await storeMetalPrices(db, [p.metal], day);
    } else if (d.pricing) {
      const p = d.pricing;
      countLookup(auth.user.id);
      const card = await priced(() => fetchCard(p.source, p.cardId));
      if (!card) throw new UserFacingError("That card isn't in the catalog any more.");
      if (!(p.variant in card.prices)) throw new UserFacingError("That printing isn't listed for this card.");
      await ensureMarketQuotes([], true);
      await storeCardPrices(db, card, day, await eurUsdRate());
      const label = `${card.name} · ${card.setName} ${card.number} · ${variantLabel(p.source, p.variant)}`.slice(0, 200);
      pricing = { source: p.source, cardId: card.cardId, variant: p.variant, label };
    }

    const state: ItemPricingState | null = pricing ? { pricing, follow: d.follow } : null;
    // Alerts are on the price of one: they stay only while that price stays the same one.
    const samePrice = (a: ItemPricing | null | undefined, b: ItemPricing | null) => {
      if (!a || !b || priceKeyString(priceKey(a)) !== priceKeyString(priceKey(b))) return false;
      return a.source !== "metal" || (b.source === "metal" && a.fineOzMicro === b.fineOzMicro);
    };
    await db.transaction(async (tx) => {
      await lockActiveCollection(tx, item.accountId);
      const row = await lockedItem(tx, item.id);
      if (row.soldOn && pricing) throw new UserFacingError("It's sold: there's no price to follow.");
      const keepAlerts = samePrice(row.pricing?.pricing, pricing);
      let values = row.values ?? [];
      if (state?.follow && !row.soldOn) {
        const latest = (await latestPrices(tx, [priceKey(state.pricing)], day)).get(priceKeyString(priceKey(state.pricing))) ?? null;
        values = marketValues(itemFacts(row), state.pricing, latest, today, true) ?? values;
      }
      await tx
        .update(collectionItems)
        .set({ pricing: state, alerts: keepAlerts ? row.alerts : [], values, updatedAt: new Date() })
        .where(eq(collectionItems.id, item.id));
      await rebuildCollectionBalance(tx, item.accountId, today);
    });
    done();
    return null;
  });
}

const alertSchema = alertInputSchema.extend({ itemId: z.uuid() });

/**
 * The person's own price alert on an item (viewer access is enough: it changes nothing anyone else sees). Both empty
 * removes it. Crossings count from the next stored price on.
 */
export async function setItemPriceAlertAction(input: z.input<typeof alertSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = alertSchema.parse(input);
    const item = await itemFor(auth, d.itemId, "viewer");
    if (!item.pricing) throw new UserFacingError("Link it to a market price first.");
    if (item.soldOn) throw new UserFacingError("It's sold.");
    const { above, below } = checked(() => ({ above: parseItemMoney(d.above, "Above", null), below: parseItemMoney(d.below, "Below", null) }));
    if (above === 0 || below === 0) throw new UserFacingError("An alert needs a price above $0.00.");
    if (above !== null && below !== null && below >= above) throw new UserFacingError("The lower price has to be under the higher one.");
    await db.transaction(async (tx) => {
      const row = await lockedItem(tx, item.id);
      const others = (row.alerts ?? []).filter((a) => a.userId !== auth.user.id);
      const mine: ItemAlert[] = above === null && below === null ? [] : [{ userId: auth.user.id, above, below, setOn: priceDay() }];
      await tx.update(collectionItems).set({ alerts: [...others, ...mine] }).where(eq(collectionItems.id, item.id));
    });
    revalidatePath("/investments/collections");
    return null;
  });
}

// --- Cost lines -------------------------------------------------------------------------------------------

const costSchema = costInputSchema.extend({ itemId: z.uuid(), id: z.uuid().optional() });

/** The item's figure for a kind of cost after its lines changed. */
async function syncCostTotal(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], itemId: string, kind: CostKind) {
  const lines = await tx.select({ kind: collectionCosts.kind, cents: collectionCosts.cents }).from(collectionCosts).where(and(eq(collectionCosts.itemId, itemId), eq(collectionCosts.kind, kind)));
  const total = sumLines(lines as { kind: CostKind; cents: number }[], kind);
  await tx
    .update(collectionItems)
    .set(kind === "other" ? { otherCostsCents: total, updatedAt: new Date() } : { sellingCostsCents: total, updatedAt: new Date() })
    .where(eq(collectionItems.id, itemId));
}

/**
 * Add or change a cost line (grading, shipping, fees). Editor access. Selling costs only once it's sold. The first
 * line of a kind keeps a total typed before as its own line, so nothing typed is lost.
 */
export async function saveCollectionCostAction(input: CostInput & { itemId: string; id?: string }, saveId?: string) {
  return runSave(input?.id ? undefined : saveId, input, async () => {
    const auth = await requireSession();
    const d = costSchema.parse(input);
    const item = await itemFor(auth, d.itemId, "editor");
    if (d.kind === "selling" && !item.soldOn) throw new UserFacingError("Mark it as sold first.");
    const today = await householdToday(auth);
    const { paidOn, cents } = checked(() => ({ paidOn: checkDay(d.paidOn, "Paid", today), cents: parseItemMoney(d.amount, "Amount", null) }));
    if (cents === null) throw new UserFacingError("Enter the amount.");
    const id = await db.transaction(async (tx) => {
      await lockActiveCollection(tx, item.accountId);
      const row = await lockedItem(tx, item.id);
      if (d.kind === "selling" && !row.soldOn) throw new UserFacingError("Mark it as sold first.");
      const lines = await tx
        .select({ id: collectionCosts.id })
        .from(collectionCosts)
        .where(and(eq(collectionCosts.itemId, item.id), eq(collectionCosts.kind, d.kind)));
      let id = d.id;
      if (id) {
        if (!lines.some((l) => l.id === id)) throw new UserFacingError("Unknown cost.");
        await tx.update(collectionCosts).set({ paidOn, label: d.label, cents, updatedAt: new Date() }).where(eq(collectionCosts.id, id));
      } else {
        if (lines.length >= COLLECTION_LIMITS.costs) throw new UserFacingError(`An item can have ${COLLECTION_LIMITS.costs} cost lines of each kind at most.`);
        const typed = d.kind === "other" ? row.otherCostsCents : (row.sellingCostsCents ?? 0);
        if (!lines.length && typed > 0) {
          await tx.insert(collectionCosts).values({
            householdId: row.householdId,
            itemId: row.id,
            kind: d.kind,
            paidOn: d.kind === "other" ? row.boughtOn : row.soldOn!,
            label: d.kind === "other" ? "Other costs" : "Selling costs",
            cents: typed,
            createdByUserId: auth.user.id,
          });
        }
        const [line] = await tx
          .insert(collectionCosts)
          .values({ householdId: row.householdId, itemId: row.id, kind: d.kind, paidOn, label: d.label, cents, createdByUserId: auth.user.id })
          .returning({ id: collectionCosts.id });
        id = line.id;
      }
      await syncCostTotal(tx, item.id, d.kind);
      return id!;
    });
    done();
    return { id };
  });
}

/** The cost line and the person's editor access on its item, or "Unknown cost.". */
async function costFor(auth: AuthContext, costId: string) {
  const [cost] = await db
    .select()
    .from(collectionCosts)
    .where(and(eq(collectionCosts.id, costId), eq(collectionCosts.householdId, auth.user.householdId)));
  if (!cost) throw new UserFacingError("Unknown cost.");
  let item;
  try {
    item = await itemFor(auth, cost.itemId, "editor");
  } catch (err) {
    if (err instanceof UserFacingError && err.message === "Unknown item.") throw new UserFacingError("Unknown cost.");
    throw err;
  }
  return { ...cost, accountId: item.accountId };
}

/** Remove a cost line (its receipt goes when no other line uses it). */
export async function deleteCollectionCostAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { id } = z.object({ id: z.uuid() }).parse(input);
    const cost = await costFor(auth, id);
    await db.transaction(async (tx) => {
      await lockActiveCollection(tx, cost.accountId);
      await tx.select({ id: collectionItems.id }).from(collectionItems).where(eq(collectionItems.id, cost.itemId)).for("update");
      await tx.delete(collectionCosts).where(eq(collectionCosts.id, cost.id));
      await syncCostTotal(tx, cost.itemId, cost.kind as CostKind);
    });
    await removeUnusedCollectionReceipts(cost.householdId, [cost.receiptId]);
    done();
    return null;
  });
}

/** Take the receipt off a cost line (the line stays). */
export async function detachCollectionReceiptAction(input: { costId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { costId } = z.object({ costId: z.uuid() }).parse(input);
    const cost = await costFor(auth, costId);
    if (!cost.receiptId) return null;
    await db.update(collectionCosts).set({ receiptId: null, updatedAt: new Date() }).where(eq(collectionCosts.id, cost.id));
    await removeUnusedCollectionReceipts(cost.householdId, [cost.receiptId]);
    done();
    return null;
  });
}

/**
 * Owner or admin: the household's PSA key for cert lookups (`undefined` keeps it, `null` removes it). Stored encrypted,
 * never sent back to a browser.
 */
export async function saveGradingSettingsAction(input: { psaToken: string | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    if (!isAdmin(auth)) throw new AuthorizationError("Only the household owner or an admin can change this.");
    const d = z.object({ psaToken: z.string().trim().min(20, "That doesn't look like a PSA key.").max(4000).nullable() }).parse(input);
    const householdId = auth.user.householdId;
    const encryptedPsaToken = d.psaToken ? encryptString(d.psaToken.replace(/^bearer\s+/i, ""), psaTokenAad(householdId)) : null;
    await db
      .insert(collectionSettings)
      .values({ householdId, encryptedPsaToken, updatedByUserId: auth.user.id })
      .onConflictDoUpdate({ target: collectionSettings.householdId, set: { encryptedPsaToken, updatedByUserId: auth.user.id, updatedAt: new Date() } });
    revalidatePath("/settings/household");
    revalidatePath("/investments/collections");
    return null;
  });
}
