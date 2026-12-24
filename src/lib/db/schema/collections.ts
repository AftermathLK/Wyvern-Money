import { sql } from "drizzle-orm";
import { bigint, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import type { ItemAlert, ItemPricingState } from "@/lib/finance/collectible-prices";
import type { ItemValue } from "@/lib/finance/collections";
import { accounts } from "./accounts";
import { createdAt, households, updatedAt, users } from "./auth";
import { collectibleKindEnum } from "./enums";
import { transactions } from "./transactions";

/**
 * One thing in a collection (Investments → Collections): a card, coin, bar, sealed box… and, once sold, its sale.
 * A collection is a manual other-asset account (`accounts.metadata.collection`); access follows that account.
 * Money is integer cents for the whole quantity. `values` holds typed values (each from its day on); before the
 * first the item is worth its cost. Selling part of a quantity splits the row first (`splitItem`).
 * `pricing` links it to a market price (a card's, or a metal's spot); the daily job then adds values from it.
 * `alerts`: each person's own price alert on one of it. `other_costs_cents` / `selling_costs_cents` equal the
 * sum of its `collection_costs` lines of that kind whenever it has any. A graded slab carries its grader and cert
 * number (`GRADERS`); a cert is one slab, so its quantity is 1.
 */
export const collectionItems = pgTable(
  "collection_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    kind: collectibleKindEnum("kind").notNull(),
    name: text("name").notNull(),
    setName: text("set_name"),
    number: text("number"),
    /** Condition or grade as typed: "Raw NM", "PSA 10", "MS65". */
    grade: text("grade"),
    /** Who graded it (`GRADERS`), with the cert number printed on the slab. */
    grader: varchar("grader", { length: 10 }),
    certNumber: varchar("cert_number", { length: 20 }),
    quantity: integer("quantity").notNull().default(1),
    boughtOn: date("bought_on", { mode: "string" }).notNull(),
    costCents: bigint("cost_cents", { mode: "number" }).notNull().default(0),
    otherCostsCents: bigint("other_costs_cents", { mode: "number" }).notNull().default(0),
    purchaseTransactionId: uuid("purchase_transaction_id").references(() => transactions.id, { onDelete: "set null" }),
    values: jsonb("values").$type<ItemValue[]>().notNull().default(sql`'[]'::jsonb`),
    soldOn: date("sold_on", { mode: "string" }),
    salePriceCents: bigint("sale_price_cents", { mode: "number" }),
    sellingCostsCents: bigint("selling_costs_cents", { mode: "number" }),
    saleTransactionId: uuid("sale_transaction_id").references(() => transactions.id, { onDelete: "set null" }),
    notes: text("notes"),
    pricing: jsonb("pricing").$type<ItemPricingState>(),
    alerts: jsonb("alerts").$type<ItemAlert[]>().notNull().default(sql`'[]'::jsonb`),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("collection_items_account_idx").on(t.accountId),
    index("collection_items_household_idx").on(t.householdId),
    check("collection_items_quantity_check", sql`${t.quantity} > 0`),
    check("collection_items_costs_check", sql`${t.costCents} >= 0 and ${t.otherCostsCents} >= 0`),
    check("collection_items_grader_check", sql`${t.grader} is null or ${t.grader} in ('psa', 'cgc', 'bgs', 'sgc', 'pcgs', 'ngc', 'other')`),
    check("collection_items_cert_check", sql`${t.certNumber} is null or (${t.grader} is not null and ${t.quantity} = 1)`),
    check(
      "collection_items_sale_check",
      sql`(${t.soldOn} is null and ${t.salePriceCents} is null and ${t.sellingCostsCents} is null and ${t.saleTransactionId} is null)
        or (${t.soldOn} is not null and ${t.soldOn} >= ${t.boughtOn} and ${t.salePriceCents} >= 0 and ${t.sellingCostsCents} >= 0)`,
    ),
  ],
);

/**
 * Photos of a collection item. Files live beside receipts (`RECEIPTS_DIR/<householdId>/<id>`, JPEG only, no EXIF):
 * the backup carries these rows, not the files. Viewing follows the item's collection account.
 */
export const collectionPhotos = pgTable(
  "collection_photos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => collectionItems.id, { onDelete: "cascade" }),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
    fileName: varchar("file_name", { length: 160 }).notNull(),
    contentType: varchar("content_type", { length: 40 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: varchar("sha256", { length: 64 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("collection_photos_item_idx").on(t.itemId),
    index("collection_photos_household_idx").on(t.householdId),
    unique("collection_photos_item_sha_unique").on(t.itemId, t.sha256),
  ],
);

/**
 * Receipts for a collection's costs (grading, postage, fees): JPEG or PDF files beside the transaction receipts
 * (`RECEIPTS_DIR/<householdId>/<id>`), rows only in backups. A receipt belongs to the collection, so one invoice can
 * back cost lines of several items; it's removed with its last line.
 */
export const collectionReceipts = pgTable(
  "collection_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
    fileName: varchar("file_name", { length: 160 }).notNull(),
    contentType: varchar("content_type", { length: 40 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: varchar("sha256", { length: 64 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("collection_receipts_household_idx").on(t.householdId),
    unique("collection_receipts_account_sha_unique").on(t.accountId, t.sha256),
  ],
);

/**
 * An item's costs line by line: `other` (shipping to you, grading, sales tax) and, once sold, `selling` (fees,
 * postage). Cents for the item's whole quantity; a part sale splits each line by quantity to the cent.
 */
export const collectionCosts = pgTable(
  "collection_costs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => collectionItems.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 10 }).notNull(),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    label: text("label").notNull(),
    cents: bigint("cents", { mode: "number" }).notNull(),
    receiptId: uuid("receipt_id").references(() => collectionReceipts.id, { onDelete: "set null" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("collection_costs_item_idx").on(t.itemId),
    index("collection_costs_receipt_idx").on(t.receiptId),
    check("collection_costs_kind_check", sql`${t.kind} in ('other', 'selling')`),
    check("collection_costs_cents_check", sql`${t.cents} >= 0`),
  ],
);

/**
 * Market prices by day: a card printing's (TCGdex for Pokémon, Scryfall for Magic; `usd_cents` = the dollar price, or
 * Cardmarket's euros at that day's rate) and a metal's per troy ounce (source `metal`, card id = the metal, variant
 * `oz`). One row per day. Global market data with no user data in it, like `security_price_history`: not in backups.
 */
export const collectiblePrices = pgTable(
  "collectible_prices",
  {
    source: varchar("source", { length: 16 }).notNull(),
    cardId: text("card_id").notNull(),
    variant: varchar("variant", { length: 40 }).notNull(),
    day: date("day", { mode: "string" }).notNull(),
    usdCents: bigint("usd_cents", { mode: "number" }),
    eurCents: bigint("eur_cents", { mode: "number" }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.source, t.cardId, t.variant, t.day] })],
);

/**
 * A household's settings for finding what its items are: the PSA cert lookup key (AES-GCM, AAD
 * `psa-token:<householdId>`, in backup SECRETS, never sent back) and how many lookups it used today (UTC; PSA's free
 * plan allows 100 a day).
 */
export const collectionSettings = pgTable("collection_settings", {
  householdId: uuid("household_id")
    .primaryKey()
    .references(() => households.id, { onDelete: "cascade" }),
  encryptedPsaToken: text("encrypted_psa_token"),
  /** "YYYY-MM-DD" (UTC) of `psa_used`. */
  psaDay: varchar("psa_day", { length: 10 }),
  psaUsed: integer("psa_used").notNull().default(0),
  updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
