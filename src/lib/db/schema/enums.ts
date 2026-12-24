import { pgEnum } from "drizzle-orm/pg-core";

export const userRoleEnum = pgEnum("user_role", ["owner", "admin", "member"]);

export const accessLevelEnum = pgEnum("access_level", ["owner", "editor", "viewer"]);

export const accountVisibilityEnum = pgEnum("account_visibility", ["personal", "shared"]);

export const accountClassEnum = pgEnum("account_class", [
  "checking",
  "savings",
  "cash",
  "credit_card",
  "loan",
  "investment",
  "retirement",
  "real_estate",
  "vehicle",
  "other_asset",
  "other_liability",
]);

export const providerIdEnum = pgEnum("provider_id", [
  "plaid",
  "snaptrade",
  "simplefin",
  "teller",
  "manual",
  "demo",
]);

export const connectionStatusEnum = pgEnum("connection_status", [
  "active",
  "error",
  "reauth_required",
  "disabled",
]);

export const transactionStatusEnum = pgEnum("transaction_status", ["pending", "posted", "reconciled"]);

export const categorizedByEnum = pgEnum("categorized_by", [
  "none",
  "provider",
  "rule",
  "memory",
  "ai",
  "user",
]);

/** Ownership scope for categories, groups, rules, recurring series. */
export const ownershipScopeEnum = pgEnum("ownership_scope", ["family", "personal"]);

export const budgetModeEnum = pgEnum("budget_mode", ["monthly_reset", "rollover_envelope"]);

export const categoryGroupKindEnum = pgEnum("category_group_kind", [
  "income",
  "fixed",
  "variable",
  "savings",
]);

/** Where a goal's progress comes from: linked accounts' balances, a budget category, or typed by hand. */
export const goalTrackingEnum = pgEnum("goal_tracking", ["accounts", "category", "manual"]);

/**
 * Where a category's (or a tagged transaction's) money lands in the yearly tax summary. US lines;
 * labels, sections and signs live in `finance/tax.ts`.
 */
export const taxLineEnum = pgEnum("tax_line", [
  "wages",
  "interest",
  "dividends",
  "capital_gain_distributions",
  "business_income",
  "rental_income",
  "other_income",
  "estimated_federal",
  "estimated_state",
  "charity",
  "medical",
  "mortgage",
  "property_tax",
  "childcare",
  "education",
  "hsa",
  "ira",
  "business_expense",
  "rental_expense",
]);

/** How a paystub arrived: a PDF read in the browser, a Paperless document, or typed in. */
export const paystubSourceEnum = pgEnum("paystub_source", ["upload", "paperless", "manual"]);

/**
 * What became of one email in a person's alerts inbox: a transaction or balance was recorded, it was
 * already there, it waits for its card to get an account, it was left alone (a reminder, marketing,
 * an ignored card), it failed the sender check, or it couldn't be read.
 */
export const emailOutcomeEnum = pgEnum("email_outcome", [
  "imported",
  "duplicate",
  "waiting",
  "ignored",
  "rejected",
  "unreadable",
]);

export const syncStatusEnum = pgEnum("sync_status", ["running", "success", "partial", "error", "skipped"]);

export const syncTriggerEnum = pgEnum("sync_trigger", ["manual", "scheduled", "initial", "webhook"]);

export const recurringFrequencyEnum = pgEnum("recurring_frequency", [
  "weekly",
  "biweekly",
  "semimonthly",
  "monthly",
  "quarterly",
  "semiannual",
  "annual",
]);

export const securityTypeEnum = pgEnum("security_type", [
  "equity",
  "etf",
  "mutual_fund",
  "fixed_income",
  "crypto",
  "cash",
  "option",
  "other",
]);

export const notificationTypeEnum = pgEnum("notification_type", [
  "large_transaction",
  "budget_warning",
  "budget_exceeded",
  "bill_upcoming",
  "low_balance",
  "subscription",
  "fee",
  "refund",
  "collectible",
  "connection_error",
  "sync_complete",
  "digest",
  "security",
  "system",
]);

/** An expected refund: waiting for it, back (a deposit confirmed, or marked by hand), or no longer expected. */
export const refundStatusEnum = pgEnum("refund_status", ["open", "received", "cancelled"]);

/** What a collection item is (`COLLECTIBLE_KINDS` in finance/collections.ts). */
export const collectibleKindEnum = pgEnum("collectible_kind", ["card", "sealed", "coin", "bullion", "other"]);

export const notificationSeverityEnum = pgEnum("notification_severity", [
  "info",
  "success",
  "warning",
  "critical",
]);

export const digestFrequencyEnum = pgEnum("digest_frequency", ["off", "daily", "weekly", "monthly"]);

export const memorySourceEnum = pgEnum("memory_source", ["user", "rule", "ai", "import"]);

/**
 * A verdict on a possible transfer: a pair (outflow + inflow) or a single row. "dismissed" is a
 * person saying no (auto-matching then never pairs them); the ai_* ones are suggestions.
 */
export const transferVerdictEnum = pgEnum("transfer_verdict", [
  "dismissed",
  "ai_match",
  "ai_no_match",
  "ai_transfer",
  "ai_not_transfer",
  "ai_unsure",
]);

export type UserRole = (typeof userRoleEnum.enumValues)[number];
export type AccessLevel = (typeof accessLevelEnum.enumValues)[number];
export type AccountVisibility = (typeof accountVisibilityEnum.enumValues)[number];
export type AccountClass = (typeof accountClassEnum.enumValues)[number];
export type ProviderId = (typeof providerIdEnum.enumValues)[number];
export type ConnectionStatus = (typeof connectionStatusEnum.enumValues)[number];
export type TransactionStatus = (typeof transactionStatusEnum.enumValues)[number];
export type CategorizedBy = (typeof categorizedByEnum.enumValues)[number];
export type OwnershipScope = (typeof ownershipScopeEnum.enumValues)[number];
export type BudgetMode = (typeof budgetModeEnum.enumValues)[number];
export type CategoryGroupKind = (typeof categoryGroupKindEnum.enumValues)[number];
export type GoalTracking = (typeof goalTrackingEnum.enumValues)[number];
export type TaxLine = (typeof taxLineEnum.enumValues)[number];
export type PaystubSource = (typeof paystubSourceEnum.enumValues)[number];
export type SyncStatus = (typeof syncStatusEnum.enumValues)[number];
export type SyncTrigger = (typeof syncTriggerEnum.enumValues)[number];
export type RecurringFrequency = (typeof recurringFrequencyEnum.enumValues)[number];
export type SecurityType = (typeof securityTypeEnum.enumValues)[number];
export type NotificationType = (typeof notificationTypeEnum.enumValues)[number];
export type TransferVerdict = (typeof transferVerdictEnum.enumValues)[number];
export type EmailOutcome = (typeof emailOutcomeEnum.enumValues)[number];
export type RefundStatus = (typeof refundStatusEnum.enumValues)[number];
