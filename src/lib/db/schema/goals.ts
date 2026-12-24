import { bigint, date, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { createdAt, households, updatedAt, users } from "./auth";
import { categories } from "./budget";
import { goalTrackingEnum, ownershipScopeEnum } from "./enums";

/**
 * Savings goals and sinking funds. Family goals are seen and edited by every member; personal ones only
 * by their owner. Progress is worked out when read (`finance/goals.ts`, `data/goals.ts`), never stored.
 */
export const goals = pgTable(
  "goals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    scope: ownershipScopeEnum("scope").notNull().default("family"),
    /** Set for personal goals: the only person who sees it. */
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    tracking: goalTrackingEnum("tracking").notNull(),
    targetCents: bigint("target_cents", { mode: "number" }).notNull(),
    /** Ready by the start of this month (YYYY-MM-01); null = no date. */
    targetMonth: date("target_month", { mode: "string" }),
    /** Sinking fund: once the target month has passed, the next one is this many months later. */
    repeatMonths: integer("repeat_months"),
    /** What the person plans to put in each month (optional). */
    monthlyCents: bigint("monthly_cents", { mode: "number" }),
    /** accounts: count only what the balances gained after this day (null = the whole balance). */
    countFrom: date("count_from", { mode: "string" }),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    /** manual: the amount saved so far, typed by a person. */
    manualCents: bigint("manual_cents", { mode: "number" }),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Done or set aside: kept, listed apart. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("goals_household_idx").on(t.householdId)],
);

/** The accounts whose balances make up a goal tracked by accounts. */
export const goalAccounts = pgTable(
  "goal_accounts",
  {
    goalId: uuid("goal_id")
      .notNull()
      .references(() => goals.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.goalId, t.accountId] }), index("goal_accounts_account_idx").on(t.accountId)],
);
