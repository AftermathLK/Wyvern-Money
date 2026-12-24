import { index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import type { SavedReportDefinition, WatchTarget } from "@/lib/finance/custom-report";
import { createdAt, households, updatedAt, users } from "./auth";
import { ownershipScopeEnum } from "./enums";

/**
 * Saved custom reports (Reports → Custom). Family ones are seen and edited by every member and only ever read shared
 * accounts and family categories; personal ones only by their owner. A report with a target is a watchlist: Overview
 * shows how it stands against it.
 */
export const savedReports = pgTable(
  "saved_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    scope: ownershipScopeEnum("scope").notNull().default("personal"),
    /** Set for personal reports: the only person who sees it. */
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    /** The filters, measure, grouping and period, and which accounts it reads (`scope`, fixed for family reports). */
    definition: jsonb("definition").$type<SavedReportDefinition>().notNull(),
    /** A watchlist's target for the report's total; null = a plain saved report. */
    target: jsonb("target").$type<WatchTarget>(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("saved_reports_household_idx").on(t.householdId)],
);
