import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, households, updatedAt, users } from "./auth";
import { connectionStatusEnum, providerIdEnum, syncStatusEnum, syncTriggerEnum } from "./enums";
import type { ConnectionSettings } from "./types";

/** Household-level provider credentials (e.g. Plaid client id/secret). AES-256-GCM encrypted JSON. */
export const providerConfigs = pgTable(
  "provider_configs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    provider: providerIdEnum("provider").notNull(),
    encryptedConfig: text("encrypted_config").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Whose own provider account the keys open (a personal API key): only they connect with it (`providers/key-holder.ts`). */
    keyHolderUserId: uuid("key_holder_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("provider_configs_household_provider_unique").on(t.householdId, t.provider)],
);

/** A linked institution / login. Owned by the user who linked it. */
export const connections = pgTable(
  "connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: providerIdEnum("provider").notNull(),
    displayName: text("display_name").notNull(),
    institutionId: text("institution_id"),
    institutionName: text("institution_name"),
    /** Provider environment (plaid: sandbox|production; retired teller rows: sandbox|development|production). */
    environment: text("environment"),
    /** AES-256-GCM encrypted JSON (access tokens, access URLs, user secrets). */
    encryptedCredentials: text("encrypted_credentials"),
    status: connectionStatusEnum("status").notNull().default("active"),
    /** Incremental sync cursor (Plaid /transactions/sync). */
    syncCursor: text("sync_cursor"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** Provider request quota tracking (SimpleFIN: 24/day). */
    rateLimitDate: date("rate_limit_date", { mode: "string" }),
    rateLimitCount: integer("rate_limit_count").notNull().default(0),
    settings: jsonb("settings").$type<ConnectionSettings>().notNull().default(sql`'{}'::jsonb`),
    /** Non-secret provider metadata (item id, institution url ...). */
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("connections_household_idx").on(t.householdId),
    index("connections_user_idx").on(t.userId),
    index("connections_institution_idx").on(t.householdId, t.provider, t.institutionId),
  ],
);

export const syncLogs = pgTable(
  "sync_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    triggeredByUserId: uuid("triggered_by_user_id").references(() => users.id, { onDelete: "set null" }),
    trigger: syncTriggerEnum("trigger").notNull().default("manual"),
    status: syncStatusEnum("status").notNull().default("running"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    accountsSynced: integer("accounts_synced").notNull().default(0),
    transactionsAdded: integer("transactions_added").notNull().default(0),
    transactionsUpdated: integer("transactions_updated").notNull().default(0),
    transactionsRemoved: integer("transactions_removed").notNull().default(0),
    holdingsSynced: integer("holdings_synced").notNull().default(0),
    warnings: jsonb("warnings").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    error: text("error"),
  },
  (t) => [index("sync_logs_connection_idx").on(t.connectionId, t.startedAt)],
);

/**
 * Property value estimates (RentCast) for the household's manual real-estate accounts: the
 * household's own API key (AES-256-GCM, AAD `valuation-api-key:<householdId>`) and a monthly
 * cap that Wyvern Money enforces itself, since RentCast bills lookups past the free plan.
 */
export const valuationSettings = pgTable("valuation_settings", {
  householdId: uuid("household_id")
    .primaryKey()
    .references(() => households.id, { onDelete: "cascade" }),
  encryptedApiKey: text("encrypted_api_key"),
  monthlyLimit: integer("monthly_limit").notNull().default(40),
  /** "YYYY-MM" of `usage_count`. */
  usageMonth: text("usage_month"),
  usageCount: integer("usage_count").notNull().default(0),
  updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
