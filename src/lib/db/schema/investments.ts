import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { TargetWeights } from "@/lib/finance/target-mix";
import { accounts } from "./accounts";
import { createdAt, households, updatedAt, users } from "./auth";
import { ownershipScopeEnum, securityTypeEnum } from "./enums";

export const holdings = pgTable(
  "holdings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** Stable per-account key: ticker, or provider security id when no ticker. */
    securityKey: text("security_key").notNull(),
    ticker: text("ticker"),
    name: text("name"),
    securityType: securityTypeEnum("security_type").notNull().default("other"),
    quantity: numeric("quantity", { precision: 18, scale: 6 }).notNull(),
    price: numeric("price", { precision: 18, scale: 6 }).notNull().default("0"),
    marketValueCents: bigint("market_value_cents", { mode: "number" }).notNull(),
    costBasisCents: bigint("cost_basis_cents", { mode: "number" }),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    priceAsOf: timestamp("price_as_of", { withTimezone: true }),
    isManual: boolean("is_manual").notNull().default(false),
    externalId: text("external_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    rawPayload: jsonb("raw_payload"),
    /**
     * The fund's yearly cost as a person typed it, in parts per million of the value (0.03% = 300): for a fund Yahoo has
     * no cost for (no ticker), or to correct one. Syncs leave it alone. Null = Yahoo's, if any (`finance/fund-fees.ts`).
     */
    expenseRatioPpm: integer("expense_ratio_ppm"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("holdings_account_security_unique").on(t.accountId, t.securityKey)],
);

export const holdingSnapshots = pgTable(
  "holding_snapshots",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    securityKey: text("security_key").notNull(),
    snapshotDate: date("snapshot_date", { mode: "string" }).notNull(),
    ticker: text("ticker"),
    quantity: numeric("quantity", { precision: 18, scale: 6 }).notNull(),
    /** Exact per-unit price (numeric, not cents — see CLAUDE.md §6). */
    price: numeric("price", { precision: 18, scale: 6 }).notNull(),
    marketValueCents: bigint("market_value_cents", { mode: "number" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.securityKey, t.snapshotDate] })],
);

/** Quote cache (yahoo-finance2) — Phase 2. */
export const securityPrices = pgTable("security_prices", {
  ticker: text("ticker").primaryKey(),
  name: text("name"),
  currency: varchar("currency", { length: 3 }).notNull().default("USD"),
  price: numeric("price", { precision: 18, scale: 6 }).notNull(),
  previousClose: numeric("previous_close", { precision: 18, scale: 6 }),
  dayChangeBps: integer("day_change_bps"),
  assetClass: text("asset_class"),
  sector: text("sector"),
  exchange: text("exchange"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  raw: jsonb("raw"),
  /** Newest day in `security_price_history` for this symbol, and when its history was last asked for. */
  historyThrough: date("history_through", { mode: "string" }),
  historyFetchedAt: timestamp("history_fetched_at", { withTimezone: true }),
});

/**
 * Daily closing prices (yahoo-finance2), keyed like `security_prices` by Yahoo symbol: price history for
 * held securities. Global market data with no user data in it, so not part of household backups.
 */
export const securityPriceHistory = pgTable(
  "security_price_history",
  {
    ticker: text("ticker").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    close: numeric("close", { precision: 18, scale: 6 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.ticker, t.date] })],
);

/**
 * Dividends per share by ex-date (yahoo-finance2 chart events), keyed like `security_price_history` and
 * on the same split-adjusted scale: total returns for the market comparison. Global market data with no
 * user data in it, so not part of household backups.
 */
export const securityDividends = pgTable(
  "security_dividends",
  {
    ticker: text("ticker").notNull(),
    exDate: date("ex_date", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 18, scale: 6 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.ticker, t.exDate] })],
);

/**
 * Target mix (Investments): the share of each asset class wanted. One family target per household, which every member
 * may change and which the Family scope uses; one per person, which only they see and which All and Personal use.
 * `weights` = basis points by asset class label (`ASSET_CLASSES`), adding up to 10,000; the dollars to move are worked
 * out when read (`finance/target-mix.ts`), never stored.
 */
export const investmentTargets = pgTable(
  "investment_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    scope: ownershipScopeEnum("scope").notNull(),
    /** Set for a person's own target, null for the family's. */
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    weights: jsonb("weights").$type<TargetWeights>().notNull(),
    /** A class further than this from its target (basis points of the whole) counts as off. */
    bandBps: integer("band_bps").notNull().default(500),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("investment_targets_owner_unique").on(t.householdId, t.scope, t.ownerUserId).nullsNotDistinct(),
    check("investment_targets_owner_check", sql`(${t.scope} = 'family') = (${t.ownerUserId} is null)`),
  ],
);
