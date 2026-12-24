import { bigint, boolean, date, index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, households, updatedAt, users } from "./auth";

/**
 * Where part of a planned bonus goes. plan = the debt planner, in its payoff order; debt = one card
 * or loan account; goal = a goal. An id that no longer leads anywhere counts as not planned.
 */
export interface PlannedBonusPart {
  kind: "plan" | "debt" | "goal";
  /** The account or the goal; null for the plan. */
  id: string | null;
  cents: number;
}

/**
 * Bonuses (or other one-time money) a person plans around in Planning. Always personal to them, like the
 * paystubs they come from: no one else in the household sees them, whatever their role.
 */
export const plannedBonuses = pgTable(
  "planned_bonuses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The month it's expected (YYYY-MM-01). */
    month: date("month", { mode: "string" }).notNull(),
    /** Expected every year in that month. */
    yearly: boolean("yearly").notNull().default(false),
    /** What the person expects to keep of it, after taxes. */
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    parts: jsonb("parts").$type<PlannedBonusPart[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("planned_bonuses_owner_idx").on(t.ownerUserId)],
);
