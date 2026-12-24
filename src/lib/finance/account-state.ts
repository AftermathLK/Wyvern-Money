/**
 * Which accounts take new ledger writes (plain module, browser + server): not archived, and not a feed
 * merged into another account. Entries, statement locks, imports, alert emails, fund costs and
 * collection changes all ask this; history and restore paths act on such accounts on purpose.
 * `requireActiveAccount` / `recheckActiveAccounts` in `auth/access.ts` apply it with access checks.
 */
export type InactiveReason = "archived" | "merged";

export const INACTIVE_ACCOUNT_TEXT: Record<InactiveReason, string> = {
  archived: "This account is archived. Restore it on Accounts first.",
  merged: "This feed is merged into another account. Make the change there.",
};

/** Why an account takes no new ledger writes, or null when it does. A merged feed is "merged" even when archived. */
export function inactiveReason(account: { isArchived: boolean; mergedIntoId: string | null }): InactiveReason | null {
  if (account.mergedIntoId) return "merged";
  if (account.isArchived) return "archived";
  return null;
}
