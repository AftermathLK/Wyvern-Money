import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { createdAt, households, updatedAt, users } from "./auth";
import { accessLevelEnum, accountClassEnum, accountVisibilityEnum, providerIdEnum } from "./enums";
import { connections } from "./providers";

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    provider: providerIdEnum("provider").notNull(),
    /** Provider's account id (manual accounts: generated). */
    externalId: text("external_id").notNull(),
    /** The user who linked/created the account (always has an `owner` member row). */
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    /** User override for display name. */
    customName: text("custom_name"),
    officialName: text("official_name"),
    institutionName: text("institution_name"),
    mask: text("mask"),
    accountClass: accountClassEnum("account_class").notNull(),
    subtype: text("subtype"),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    /** Net-worth contribution in cents: assets positive, liabilities negative. */
    currentBalanceCents: bigint("current_balance_cents", { mode: "number" }).notNull().default(0),
    availableBalanceCents: bigint("available_balance_cents", { mode: "number" }),
    creditLimitCents: bigint("credit_limit_cents", { mode: "number" }),
    balanceUpdatedAt: timestamp("balance_updated_at", { withTimezone: true }),
    /** Flip provider polarity for balances + transactions of this account. */
    invertSign: boolean("invert_sign").notNull().default(false),
    visibility: accountVisibilityEnum("visibility").notNull().default("personal"),
    isArchived: boolean("is_archived").notNull().default(false),
    /** Left out of account lists and pickers; still counts in net worth, transactions still show. */
    isHidden: boolean("is_hidden").notNull().default(false),
    /**
     * Set on a duplicate feed of the same real account (another connection or provider): it keeps
     * syncing as a hidden *source* of the account it points at, which shows the freshest balance of
     * the group and receives its transactions (de-duplicated via `transaction_aliases`).
     */
    mergedIntoId: uuid("merged_into_id").references((): AnyPgColumn => accounts.id, { onDelete: "set null" }),
    includeInNetWorth: boolean("include_in_net_worth").notNull().default(true),
    /**
     * Counted in income, spending and budgets (`finance/cash-flow.ts`). Null = by its class: investment and
     * retirement accounts are left out (buys, sells, dividends and reinvestments aren't everyday money), every
     * other class counts. Only the owner sets it; it never changes balances or net worth.
     */
    countInCashFlow: boolean("count_in_cash_flow"),
    sortOrder: integer("sort_order").notNull().default(0),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("accounts_connection_external_unique").on(t.connectionId, t.externalId),
    index("accounts_household_idx").on(t.householdId),
    index("accounts_merged_into_idx").on(t.mergedIntoId),
  ],
);

export const accountMembers = pgTable(
  "account_members",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessLevel: accessLevelEnum("access_level").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.userId] }), index("account_members_user_idx").on(t.userId)],
);

export const accountBalanceSnapshots = pgTable(
  "account_balance_snapshots",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    snapshotDate: date("snapshot_date", { mode: "string" }).notNull(),
    balanceCents: bigint("balance_cents", { mode: "number" }).notNull(),
    /** sync | manual | seed | import */
    source: text("source").notNull().default("sync"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.snapshotDate] })],
);
