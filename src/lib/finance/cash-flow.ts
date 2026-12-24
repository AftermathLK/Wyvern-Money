import type { AccountClass } from "@/lib/db/schema";

/**
 * Which accounts count in cash flow: income, spending and budgets (Overview, Safe to spend, Budget, every report,
 * watchlists, a card's cash buffer, budget goals and digests), the review queue and recurring suggestions. Plain
 * module (browser + server). An account left out still shows everywhere else: Transactions (behind a switch),
 * its own page, net worth, Investments, Goals that follow balances, and Taxes.
 *
 * `accounts.count_in_cash_flow` null = by class: investment and retirement accounts are left out, since their
 * buys, sells, dividends and reinvestments (a reinvested dividend is a deposit and a purchase at once) would read
 * as income and spending. The owner may turn any account in or out.
 *
 * An account in another currency than the household's counts nowhere amounts are added up, whatever was chosen: €100 is
 * not $100, and nothing here converts. The same goes for net worth (`countsInNetWorth`) and Investments; pages with totals
 * name what they leave out (`components/common/other-currency-note.tsx`).
 */

/** Classes left out unless their owner turns them in. */
export const CASH_FLOW_OFF_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>(["investment", "retirement"]);

/** What an account of this class does without a choice. */
export function cashFlowDefault(accountClass: AccountClass): boolean {
  return !CASH_FLOW_OFF_CLASSES.has(accountClass);
}

interface CashFlowFacts {
  accountClass: AccountClass;
  countInCashFlow: boolean | null;
  /** In another currency than the household's. */
  foreign: boolean;
}

export function countsInCashFlow(a: CashFlowFacts): boolean {
  return !a.foreign && (a.countInCashFlow ?? cashFlowDefault(a.accountClass));
}

/** The accounts of a list that count. */
export function cashFlowAccounts<T extends CashFlowFacts>(list: T[]): T[] {
  return list.filter(countsInCashFlow);
}

/** Is an account's balance part of net worth? */
export function countsInNetWorth(a: { includeInNetWorth: boolean; foreign: boolean }): boolean {
  return a.includeInNetWorth && !a.foreign;
}

/** What to store for a choice: null when it is the class's default, so a later class change follows the default. */
export function storedCashFlowChoice(accountClass: AccountClass, counts: boolean): boolean | null {
  return counts === cashFlowDefault(accountClass) ? null : counts;
}
