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
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { createdAt, households, updatedAt, users } from "./auth";
import { categories } from "./budget";
import { categorizedByEnum, refundStatusEnum, transactionStatusEnum, transferVerdictEnum } from "./enums";
import { importBatches } from "./learning";
import type { FeedReport, SplitShares } from "./types";

/**
 * A statement a person reconciled and locked: its closing date and balance, the balance it opened with, and
 * (through `transactions.reconciliation_id`) the rows it lists, which add up from one to the other. Balances are
 * stored like account balances (a card's is negative). A locked row's amount, date and account can't change and it
 * can't be deleted (database trigger `transactions_lock_guard`); unlocking deletes this row. One account's
 * statements follow each other: a new one closes after the newest, and opens at its closing balance.
 */
export const reconciliations = pgTable(
  "reconciliations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** First day of the statement's period (rows before it may still be on it: a purchase printed on its own date). */
    periodStart: date("period_start", { mode: "string" }).notNull(),
    closingDate: date("closing_date", { mode: "string" }).notNull(),
    openingBalanceCents: bigint("opening_balance_cents", { mode: "number" }).notNull(),
    closingBalanceCents: bigint("closing_balance_cents", { mode: "number" }).notNull(),
    /** The PDF statement it was locked from in one click. */
    importBatchId: uuid("import_batch_id").references(() => importBatches.id, { onDelete: "set null" }),
    lockedByUserId: uuid("locked_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("reconciliations_account_closing_unique").on(t.accountId, t.closingDate),
    index("reconciliations_household_idx").on(t.householdId),
  ],
);

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** Provider transaction id (manual: `manual:<uuid>`). Upsert key with account_id. */
    externalId: text("external_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    authorizedDate: date("authorized_date", { mode: "string" }),
    /** Signed cents: negative = outflow, positive = inflow. */
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    /** Original bank description, never modified. */
    rawDescription: text("raw_description").notNull(),
    /** Clean display payee (user/rule/memory editable). */
    payee: text("payee").notNull(),
    /** Normalized merchant key for merchant memory. */
    merchantKey: text("merchant_key"),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    notes: text("notes"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: transactionStatusEnum("status").notNull().default("posted"),
    /** A pending charge became this row: no other pending one can be what it was (`providers/pending.ts`). */
    wasPending: boolean("was_pending").notNull().default(false),
    isTransfer: boolean("is_transfer").notNull().default(false),
    transferPairId: uuid("transfer_pair_id").references((): AnyPgColumn => transactions.id, {
      onDelete: "set null",
    }),
    /** User explicitly set/cleared the transfer flag — auto-detection must not touch it. */
    transferUserSet: boolean("transfer_user_set").notNull().default(false),
    isExcluded: boolean("is_excluded").notNull().default(false),
    needsReview: boolean("needs_review").notNull().default(false),
    isSplit: boolean("is_split").notNull().default(false),
    /** Household expense split ratio override (userId -> bps). */
    householdSplit: jsonb("household_split").$type<SplitShares | null>(),
    categorizedBy: categorizedByEnum("categorized_by").notNull().default("none"),
    providerCategory: text("provider_category"),
    /** Set whenever a user edits; provider refreshes never overwrite user fields. */
    userModifiedAt: timestamp("user_modified_at", { withTimezone: true }),
    userModifiedBy: uuid("user_modified_by").references(() => users.id, { onDelete: "set null" }),
    rawPayload: jsonb("raw_payload"),
    /** Set for rows created by the CSV importer (undo deletes the batch). */
    importBatchId: uuid("import_batch_id").references(() => importBatches.id, { onDelete: "set null" }),
    /** The locked statement that lists it (its amount, date and account are then fixed). */
    reconciliationId: uuid("reconciliation_id").references(() => reconciliations.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /**
     * Raised by the database on every update that changes anything but `updated_at` (trigger
     * `dm_transaction_version`, migration 0032), and when its split parts change (`dm_split_parts_version`, 0033);
     * never written by the app. An edit dialog sends back the version it showed, so a change made meanwhile (a sync,
     * an import, a rule, another person) is refused.
     */
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("transactions_account_external_unique").on(t.accountId, t.externalId),
    index("transactions_reconciliation_idx").on(t.reconciliationId),
    index("transactions_household_date_idx").on(t.householdId, t.date),
    index("transactions_account_date_idx").on(t.accountId, t.date),
    index("transactions_category_idx").on(t.categoryId),
    index("transactions_merchant_idx").on(t.householdId, t.merchantKey),
    index("transactions_transfer_pair_idx").on(t.transferPairId),
    index("transactions_import_batch_idx").on(t.importBatchId),
    index("transactions_created_idx").on(t.createdAt),
  ],
);

export const transactionSplits = pgTable(
  "transaction_splits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    /** Signed cents; children sum exactly to parent amount. */
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    memo: text("memo"),
    householdSplit: jsonb("household_split").$type<SplitShares | null>(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("transaction_splits_tx_idx").on(t.transactionId)],
);

/**
 * Other feeds' ids for a transaction of a merged account group: `(account_id, external_id)` is a
 * source account's own transaction id, `transaction_id` the row it was folded into (in the account
 * the source is merged into). A synced transaction is looked up here before it is matched or inserted.
 */
export const transactionAliases = pgTable(
  "transaction_aliases",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    /** What this feed itself said, when another feed created the row (null: its own row, or matched before this was kept). */
    reported: jsonb("reported").$type<FeedReport>(),
    /** The import this feed's own row came from: unmerging gives it back to that import, and Undo of the import ends the link. */
    importBatchId: uuid("import_batch_id").references(() => importBatches.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.externalId] }),
    index("transaction_aliases_tx_idx").on(t.transactionId),
    index("transaction_aliases_import_batch_idx").on(t.importBatchId),
  ],
);

/**
 * Verdicts on possible transfers. A pair is stored as (outflow, inflow); a single row has no
 * partner. One verdict per (row, partner): a person's "dismissed" replaces an AI verdict, and
 * linking a pair removes its rows. Household-owned (travels in backups after transactions).
 */
export const transferReviews = pgTable(
  "transfer_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    partnerId: uuid("partner_id").references(() => transactions.id, { onDelete: "cascade" }),
    verdict: transferVerdictEnum("verdict").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("transfer_reviews_pair_unique").on(t.transactionId, t.partnerId).nullsNotDistinct(),
    index("transfer_reviews_household_idx").on(t.householdId),
    index("transfer_reviews_partner_idx").on(t.partnerId),
  ],
);

/**
 * A photo or PDF attached to a transaction. The file lives in the receipts folder (RECEIPTS_DIR,
 * `<household_id>/<id>`), never in the database; this row says what it is. Seeing it follows the
 * transaction's account; adding and deleting need editor access.
 */
export const transactionReceipts = pgTable(
  "transaction_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** The name it was uploaded with, cleaned (shown and used for downloads). */
    fileName: varchar("file_name", { length: 160 }).notNull(),
    /** `image/jpeg` or `application/pdf`, from the file's own bytes. */
    contentType: varchar("content_type", { length: 40 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    /** Hex SHA-256 of the stored bytes: the same file twice on one transaction is refused. */
    sha256: varchar("sha256", { length: 64 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("transaction_receipts_tx_idx").on(t.transactionId),
    index("transaction_receipts_household_idx").on(t.householdId),
    unique("transaction_receipts_tx_sha_unique").on(t.transactionId, t.sha256),
  ],
);

/**
 * One change to a transaction a person would notice (payee, category, amount, date, account, status, split,
 * transfer, excluded, notes, tags, its statement lock), written by the database trigger
 * `transactions_change_log` from whatever changed the row, and by the split code for split parts. `actor` says
 * what changed it (`ACTOR_KINDS` in `finance/change-history.ts`), `user_id` who, when a person did. `held` = a bank
 * feed reported it for a row in a locked statement, and it was not applied. Seen by whoever sees the transaction.
 */
export const transactionChanges = pgTable(
  "transaction_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    actor: varchar("actor", { length: 16 }).notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    field: varchar("field", { length: 16 }).notNull(),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    held: boolean("held").notNull().default(false),
  },
  (t) => [
    index("transaction_changes_tx_idx").on(t.transactionId, t.changedAt),
    index("transaction_changes_household_idx").on(t.householdId),
  ],
);

/**
 * A refund someone expects for a charge (Transactions → Refunds). It is seen by whoever sees the charge and
 * changed by its editors. The deposit that settles it is on the charge's own account, and one deposit settles one
 * refund at most. Nothing here counts in a total: the deposit itself does, like any other refund.
 */
export const expectedRefunds = pgTable(
  "expected_refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    /** The charge (an outflow): one expected refund per charge. */
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** What should come back, in positive cents (at most the charge). */
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    /** When it should be back by; a day later it is late. */
    expectedBy: date("expected_by", { mode: "string" }).notNull(),
    note: text("note"),
    status: refundStatusEnum("status").notNull().default("open"),
    /** The deposit a person confirmed (on the charge's account); null when marked back by hand. */
    receivedTransactionId: uuid("received_transaction_id").references(() => transactions.id, { onDelete: "set null" }),
    receivedCents: bigint("received_cents", { mode: "number" }),
    receivedOn: date("received_on", { mode: "string" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("expected_refunds_transaction_unique").on(t.transactionId),
    uniqueIndex("expected_refunds_received_unique").on(t.receivedTransactionId),
    index("expected_refunds_household_idx").on(t.householdId, t.status),
  ],
);
