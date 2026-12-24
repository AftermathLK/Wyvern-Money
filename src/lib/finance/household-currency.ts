import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Tx } from "@/lib/db";
import { accounts, collectionItems, holdings, households, transactions } from "@/lib/db/schema";
import { MoneyError } from "@/lib/money";
import { lockAccountGroups } from "./merge";

/**
 * The currency a household's totals are in (cron-safe). A bank's accounts keep the currency the bank reports; one that differs is in
 * no total (`finance/cash-flow.ts`), and nothing is ever converted. Accounts kept by hand have no currency of their own to
 * ask about: they are in the household's, and follow it. Whoever changes it may not see every account, so nothing is counted for them.
 */
export async function changeHouseholdCurrency(tx: Tx, householdId: string, to: string): Promise<void> {
  await lockAccountGroups(tx, householdId);
  const [house] = await tx.select({ from: households.baseCurrency }).from(households).where(eq(households.id, householdId)).for("update");
  const from = house.from;
  if (from === to) return;
  if (from === "USD") {
    const priced = await tx
      .select({ id: collectionItems.id })
      .from(collectionItems)
      .where(and(eq(collectionItems.householdId, householdId), isNotNull(collectionItems.pricing)))
      .limit(1);
    if (priced.length) throw new MoneyError("Something in a collection follows market prices, which come in US dollars. Everyone has to unlink theirs first.");
  }
  await tx.update(households).set({ baseCurrency: to }).where(eq(households.id, householdId));
  const moved = await tx
    .update(accounts)
    .set({ currency: to, updatedAt: new Date() })
    .where(and(eq(accounts.householdId, householdId), eq(accounts.provider, "manual"), eq(accounts.currency, from)))
    .returning({ id: accounts.id });
  const ids = moved.map((a) => a.id);
  if (ids.length) {
    await tx.update(transactions).set({ currency: to }).where(and(inArray(transactions.accountId, ids), eq(transactions.currency, from)));
    await tx.update(holdings).set({ currency: to }).where(and(inArray(holdings.accountId, ids), eq(holdings.currency, from)));
  }
}
