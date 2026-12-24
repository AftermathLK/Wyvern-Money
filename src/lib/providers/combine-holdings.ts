import { addDecimals } from "@/lib/finance/investments";
import { sumCents } from "@/lib/money";
import type { NormalizedHolding } from "./types";

/**
 * One account's holdings with each security once (plain module). A feed may list the same fund twice (a cash and a margin
 * position, two lots); holdings are kept per security, so the second would replace the first and its money be missing. Shares,
 * value and cost add up; a cost that one of them lacks is unknown for both; price and names come from the larger one. Two
 * currencies are never added: one in another currency than the account's is a security of its own then.
 */
export function combineHoldings(list: NormalizedHolding[], accountCurrency: string): NormalizedHolding[] {
  const currencies = new Map<string, Set<string>>();
  for (const h of list) currencies.set(h.securityKey, (currencies.get(h.securityKey) ?? new Set()).add(h.currency));
  const byKey = new Map<string, NormalizedHolding[]>();
  for (const h of list) {
    const own = currencies.get(h.securityKey)!.size > 1 && h.currency !== accountCurrency;
    const one = own ? { ...h, securityKey: `${h.securityKey}:${h.currency}` } : h;
    byKey.set(one.securityKey, [...(byKey.get(one.securityKey) ?? []), one]);
  }
  return [...byKey.values()].map((same) => {
    if (same.length === 1) return same[0];
    const main = same.reduce((a, b) => (Math.abs(b.marketValueCents) > Math.abs(a.marketValueCents) ? b : a));
    const costs = same.map((h) => h.costBasisCents);
    return {
      ...main,
      quantity: addDecimals(same.map((h) => h.quantity)),
      marketValueCents: sumCents(same.map((h) => h.marketValueCents)),
      costBasisCents: costs.every((c) => c != null) ? sumCents(costs as number[]) : null,
      raw: same.map((h) => h.raw),
    };
  });
}
