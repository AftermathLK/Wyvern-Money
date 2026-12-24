import { index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import type { RetirementPlan } from "@/lib/finance/retirement";
import { createdAt, households, updatedAt, users } from "./auth";

/**
 * Retirement scenarios (Planning → Retirement), at most three per person. Always personal to the person who saved
 * them, whatever their role: the accounts a plan starts from are ones they can see, and no one else reads it.
 * `plan` holds only what they typed (integer cents, rates in basis points); projections are never stored.
 */
export const retirementPlans = pgTable(
  "retirement_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    plan: jsonb("plan").$type<RetirementPlan>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("retirement_plans_owner_idx").on(t.ownerUserId)],
);
