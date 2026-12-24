import {
  bigint,
  boolean,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { createdAt, households, updatedAt, users } from "./auth";
import { budgetModeEnum, categoryGroupKindEnum, ownershipScopeEnum, recurringFrequencyEnum, taxLineEnum } from "./enums";

export const categoryGroups = pgTable(
  "category_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Drives Safe-to-Spend math: income | fixed | variable | savings. */
    kind: categoryGroupKindEnum("kind").notNull(),
    scope: ownershipScopeEnum("scope").notNull().default("family"),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("category_groups_household_idx").on(t.householdId)],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    groupId: uuid("group_id")
      .notNull()
      .references(() => categoryGroups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** lucide icon name */
    icon: text("icon"),
    color: text("color"),
    scope: ownershipScopeEnum("scope").notNull().default("family"),
    /** Set for personal categories (e.g. a partner's allowance envelope). */
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    budgetMode: budgetModeEnum("budget_mode").notNull().default("monthly_reset"),
    /** Where its money lands in the yearly tax summary (null: not tax-related). */
    taxLine: taxLineEnum("tax_line"),
    isHidden: boolean("is_hidden").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("categories_household_idx").on(t.householdId), index("categories_group_idx").on(t.groupId)],
);

export const budgetAllocations = pgTable(
  "budget_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    /** First day of the month (YYYY-MM-01). */
    month: date("month", { mode: "string" }).notNull(),
    budgetedCents: bigint("budgeted_cents", { mode: "number" }).notNull().default(0),
    notes: text("notes"),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("budget_allocations_category_month_unique").on(t.categoryId, t.month)],
);

export const recurringSeries = pgTable(
  "recurring_series",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
    scope: ownershipScopeEnum("scope").notNull().default("family"),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    payee: text("payee"),
    merchantKey: text("merchant_key"),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    /** Expected signed amount (negative = bill/outflow). */
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    /** Allowed variance in basis points for detection matching. */
    amountToleranceBps: integer("amount_tolerance_bps").notNull().default(1000),
    frequency: recurringFrequencyEnum("frequency").notNull().default("monthly"),
    /** A date of the schedule: gives its day of the month (the 31st too) or its weekday. */
    anchorDate: date("anchor_date", { mode: "string" }).notNull(),
    /** Occurrences count from this day; null = from the anchor (a found one also before it). See seriesStart. */
    startsOn: date("starts_on", { mode: "string" }),
    nextDueDate: date("next_due_date", { mode: "string" }),
    lastSeenDate: date("last_seen_date", { mode: "string" }),
    isActive: boolean("is_active").notNull().default(true),
    isAutoDetected: boolean("is_auto_detected").notNull().default(false),
    isSubscription: boolean("is_subscription").notNull().default(false),
    notes: text("notes"),
    /** Set when a detected suggestion was dismissed: the row only suppresses re-suggesting it. */
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    /** "Keep it" in the subscription audit: quiets the signs that arose before it, for a year. */
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("recurring_series_household_idx").on(t.householdId, t.nextDueDate),
    index("recurring_series_merchant_idx").on(t.householdId, t.merchantKey),
  ],
);
