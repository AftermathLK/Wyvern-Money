import type { RuleActions, RuleConditions } from "@/lib/db/schema/types";
import { formatBpsPercent } from "@/lib/finance/rule-split";
import { OP_LABEL } from "@/lib/finance/rules";
import { formatCents } from "@/lib/money";

/** Plain-language rule summary ("When … → …"), shared by the list and the apply dialog. */
export function describeConditions(
  c: RuleConditions,
  currency: string,
  accountName: (id: string) => string | undefined,
  elsewhere = false,
): string[] {
  const parts: string[] = [];
  if (c.payee) parts.push(`description ${OP_LABEL[c.payee.op]} “${c.payee.value}”${c.payee.caseSensitive ? " (exact case)" : ""}`);
  if (c.direction) parts.push(c.direction === "outflow" ? "money out" : "money in");
  const fmt = (n: number) => formatCents(n, { currency });
  if (c.amountMinCents != null && c.amountMaxCents != null) parts.push(`${fmt(c.amountMinCents)}–${fmt(c.amountMaxCents)}`);
  else if (c.amountMinCents != null) parts.push(`at least ${fmt(c.amountMinCents)}`);
  else if (c.amountMaxCents != null) parts.push(`at most ${fmt(c.amountMaxCents)}`);
  const names = (c.accountIds ?? []).flatMap((id) => accountName(id) ?? []);
  if (elsewhere) names.push("accounts you can't see");
  if (names.length) parts.push(`on ${names.join(", ")}`);
  return parts;
}

export function describeActions(a: RuleActions, categoryLabel: (id: string) => string, currency = "USD"): string[] {
  const parts: string[] = [];
  if (a.setCategoryId) parts.push(`category → ${categoryLabel(a.setCategoryId)}`);
  if (a.split) {
    const shares =
      a.split.mode === "percent"
        ? a.split.parts.map((p) => `${formatBpsPercent(p.bps)} ${categoryLabel(p.categoryId)}`)
        : [...a.split.parts.map((p) => `${formatCents(p.cents, { currency })} ${categoryLabel(p.categoryId)}`), `the rest ${categoryLabel(a.split.restCategoryId)}`];
    parts.push(`split → ${shares.join(" · ")}`);
  }
  if (a.setPayee) parts.push(`payee → “${a.setPayee}”`);
  if (a.setTransfer !== undefined) parts.push(a.setTransfer ? "mark as transfer" : "not a transfer");
  if (a.setExcluded !== undefined) parts.push(a.setExcluded ? "exclude from totals" : "include in totals");
  if (a.addTags?.length) parts.push(`tag ${a.addTags.map((t) => `#${t}`).join(" ")}`);
  if (a.markReviewed) parts.push("mark reviewed");
  return parts;
}

export const CHANGE_LABEL: Record<string, string> = {
  payee: "Payee",
  category: "Category",
  split: "Split",
  transfer: "Transfer",
  excluded: "Excluded",
  tags: "Tags",
  reviewed: "Reviewed",
};
