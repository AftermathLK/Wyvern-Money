/** JSONB payload shapes shared by schema + application code. */

/** Household expense split: userId -> basis points (10000 = 100%). Must sum to 10000. */
export type SplitShares = Record<string, number>;

export interface RecoveryCode {
  hash: string;
  usedAt: string | null;
}

export type RuleTextOp = "contains" | "equals" | "starts_with" | "regex";

export interface RuleConditions {
  payee?: { op: RuleTextOp; value: string; caseSensitive?: boolean };
  amountMinCents?: number; // absolute value bounds
  amountMaxCents?: number;
  direction?: "inflow" | "outflow";
  accountIds?: string[];
}

/**
 * A rule's split of a charge: percentages (hundredths of a percent, 33.33% = 3333, adding up to 100%), or
 * fixed amounts (positive cents, taking the charge's sign) with the rest to one more category.
 */
export type RuleSplit =
  | { mode: "percent"; parts: { categoryId: string; bps: number }[] }
  | { mode: "fixed"; parts: { categoryId: string; cents: number }[]; restCategoryId: string };

export interface RuleActions {
  setPayee?: string;
  setCategoryId?: string;
  /** Instead of one category: the charge split between several (`planRuleSplit`). */
  split?: RuleSplit;
  setTransfer?: boolean;
  setExcluded?: boolean;
  addTags?: string[];
  markReviewed?: boolean;
}

export interface ConnectionSettings {
  /** SimpleFIN: request pending transactions (never sends pending=0). */
  includePending?: boolean;
  /** Pause scheduled syncs for this connection. */
  scheduledSyncEnabled?: boolean;
}

export interface ImportMapping {
  date: string;
  description: string;
  amount?: string;
  debit?: string;
  credit?: string;
  category?: string;
  account?: string;
  notes?: string;
}

/** What a feed itself said of a transaction it shares with a row another feed created: unmerging gives it back. */
export interface FeedReport {
  date: string;
  authorizedDate: string | null;
  amountCents: number;
  currency: string;
  description: string;
  payee: string;
  merchantKey: string;
  pending: boolean;
}
