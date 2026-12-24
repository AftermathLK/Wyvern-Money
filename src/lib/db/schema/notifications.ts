import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, households, updatedAt, users } from "./auth";
import { digestFrequencyEnum, notificationSeverityEnum, notificationTypeEnum } from "./enums";

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: notificationTypeEnum("type").notNull(),
    severity: notificationSeverityEnum("severity").notNull().default("info"),
    title: text("title").notNull(),
    body: text("body"),
    /** In-app deep link, e.g. /transactions?id=... */
    url: text("url"),
    data: jsonb("data").$type<Record<string, unknown>>(),
    /** Idempotency key so cron re-runs never duplicate alerts. */
    dedupeKey: text("dedupe_key"),
    readAt: timestamp("read_at", { withTimezone: true }),
    pushedAt: timestamp("pushed_at", { withTimezone: true }),
    /** Push held back by quiet hours; the notifications job delivers it once they end. */
    pushPending: boolean("push_pending").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_user_idx").on(t.userId, t.createdAt),
    uniqueIndex("notifications_user_dedupe_unique").on(t.userId, t.dedupeKey),
    index("notifications_push_pending_idx").on(t.pushPending),
  ],
);

export const notificationPreferences = pgTable("notification_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  inAppEnabled: boolean("in_app_enabled").notNull().default(true),
  pushEnabled: boolean("push_enabled").notNull().default(true),
  /** Minutes after local midnight; null = no quiet hours. */
  quietHoursStart: smallint("quiet_hours_start"),
  quietHoursEnd: smallint("quiet_hours_end"),
  timezone: text("timezone"),
  notifyLargeTransactions: boolean("notify_large_transactions").notNull().default(true),
  largeTransactionThresholdCents: bigint("large_transaction_threshold_cents", { mode: "number" })
    .notNull()
    .default(50000),
  notifyBudget: boolean("notify_budget").notNull().default(true),
  notifyBills: boolean("notify_bills").notNull().default(true),
  billReminderDays: integer("bill_reminder_days").notNull().default(3),
  notifyConnectionErrors: boolean("notify_connection_errors").notNull().default(true),
  /** Warn when a checking/savings/cash account is projected to drop below the threshold. */
  notifyLowBalance: boolean("notify_low_balance").notNull().default(true),
  lowBalanceThresholdCents: bigint("low_balance_threshold_cents", { mode: "number" }).notNull().default(10000),
  /** How many days ahead the low-balance warning looks. */
  lowBalanceDays: integer("low_balance_days").notNull().default(14),
  /** A subscription's price went up, or a yearly one renews within a week. */
  notifySubscriptions: boolean("notify_subscriptions").notNull().default(true),
  /** A fee or interest charge posted (home loan interest never alerts). */
  notifyFees: boolean("notify_fees").notNull().default(true),
  /** An expected refund may have arrived, or is late. */
  notifyRefunds: boolean("notify_refunds").notNull().default(true),
  /** A collection item's market price crossed the person's own alert. */
  notifyCollectibles: boolean("notify_collectibles").notNull().default(true),
  digestFrequency: digestFrequencyEnum("digest_frequency").notNull().default("weekly"),
  digestHour: smallint("digest_hour").notNull().default(8),
  updatedAt: updatedAt(),
});

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    deviceLabel: text("device_label"),
    userAgent: text("user_agent"),
    failureCount: integer("failure_count").notNull().default(0),
    lastError: text("last_error"),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_unique").on(t.endpoint),
    index("push_subscriptions_user_idx").on(t.userId),
  ],
);
