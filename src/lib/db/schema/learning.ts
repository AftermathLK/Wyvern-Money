import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { createdAt, households, updatedAt, users } from "./auth";
import { categories } from "./budget";
import { memorySourceEnum, ownershipScopeEnum } from "./enums";
import type { ImportMapping, RuleActions, RuleConditions } from "./types";

/** Tier 1: deterministic ordered rules. */
export const rules = pgTable(
  "rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    scope: ownershipScopeEnum("scope").notNull().default("family"),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Lower runs first. */
    priority: integer("priority").notNull().default(100),
    isEnabled: boolean("is_enabled").notNull().default(true),
    conditions: jsonb("conditions").$type<RuleConditions>().notNull(),
    actions: jsonb("actions").$type<RuleActions>().notNull(),
    stopProcessing: boolean("stop_processing").notNull().default(true),
    matchCount: integer("match_count").notNull().default(0),
    lastMatchedAt: timestamp("last_matched_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Who last changed what a family rule does (null: its maker): it runs on their private accounts, nobody else's (`ruleReaches`). */
    writtenByUserId: uuid("written_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("rules_household_priority_idx").on(t.householdId, t.priority)],
);

/** Tier 2: learned merchant -> payee/category memory. */
export const merchantMemory = pgTable(
  "merchant_memory",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    /** null = family-wide memory; set = personal memory of that user. */
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
    merchantKey: text("merchant_key").notNull(),
    cleanPayee: text("clean_payee"),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    /** Number of consistent confirmations. */
    confidence: integer("confidence").notNull().default(1),
    /** Auto-applies once confirmed (confidence >= threshold or explicit approval). */
    isConfirmed: boolean("is_confirmed").notNull().default(false),
    source: memorySourceEnum("source").notNull().default("user"),
    lastAppliedAt: timestamp("last_applied_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("merchant_memory_scope_key_unique")
      .on(t.householdId, t.ownerUserId, t.merchantKey)
      .nullsNotDistinct(),
  ],
);

/** Tier 3: optional OpenAI-compatible categorizer (one row per household). */
export const aiSettings = pgTable("ai_settings", {
  householdId: uuid("household_id")
    .primaryKey()
    .references(() => households.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  baseUrl: text("base_url"),
  encryptedApiKey: text("encrypted_api_key"),
  model: text("model"),
  temperature: numeric("temperature", { precision: 3, scale: 2 }).notNull().default("0"),
  maxBatchSize: integer("max_batch_size").notNull().default(25),
  lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
  lastTestOk: boolean("last_test_ok"),
  lastTestMessage: text("last_test_message"),
  /** Also categorize new, unmatched transactions right after each sync (cron/sync engine). */
  autoCategorize: boolean("auto_categorize").notNull().default(false),
  /** Collections: a photo of one card may be sent to the endpoint to read its name and number (opt-in). */
  identifyCards: boolean("identify_cards").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Phase 3 CSV importer saved column mappings. */
export const importProfiles = pgTable("import_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  ownerUserId: uuid("owner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  mapping: jsonb("mapping").$type<ImportMapping>().notNull(),
  dateFormat: text("date_format").notNull().default("YYYY-MM-DD"),
  /** single | debit_credit */
  amountMode: text("amount_mode").notNull().default("single"),
  invertAmounts: boolean("invert_amounts").notNull().default(false),
  hasHeader: boolean("has_header").notNull().default(true),
  delimiter: text("delimiter").notNull().default(","),
  options: jsonb("options").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One CSV import run (transactions or balance history) so it can be reviewed and undone. */
export const importBatches = pgTable(
  "import_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
    /** transactions | balances */
    kind: text("kind").notNull(),
    fileName: text("file_name"),
    totalRows: integer("total_rows").notNull().default(0),
    importedRows: integer("imported_rows").notNull().default(0),
    skippedRows: integer("skipped_rows").notNull().default(0),
    /** For balance imports: the snapshot dates written (undo removes exactly these). */
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("import_batches_household_idx").on(t.householdId, t.createdAt)],
);
