import type { ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { loggableError } from "@/lib/log-error";
import { rebuildDerivedBalances } from "./balance-history";
import { detectTransfers } from "./transfers";

/**
 * What follows a change to the ledger once it is committed (cron-safe): these accounts' transfers are matched from `since` on
 * (null: nothing new to match), then their balance history is worked out again. The change is saved by then, so a
 * failure here is logged and never thrown: reported as a failed save, it would be entered a second time. The nightly
 * job rebuilds the history, and transfers left unmatched stay among the suggestions. Returns the pairs matched.
 */
export async function afterLedgerSave(householdId: string, accountIds: string[], since: ISODate | null): Promise<number> {
  let matched = 0;
  try {
    if (since) matched = await detectTransfers(db, householdId, { since, accounts: accountIds });
  } catch (err) {
    console.error("[ledger] saved, but transfers could not be matched", loggableError(err));
  }
  try {
    await rebuildDerivedBalances(db, accountIds);
  } catch (err) {
    console.error("[ledger] saved, but the balance history could not be rebuilt", loggableError(err));
  }
  return matched;
}
