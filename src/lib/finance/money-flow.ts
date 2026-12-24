import type { CategoryGroupKind } from "@/lib/db/schema/enums";
import { sumCents, type Cents } from "@/lib/money";
import { classifyFlows } from "./budget";
import type { CategoryFlow } from "./reports";

/**
 * Reports → Flow (pure): where a period's money came from and went, for the Sankey. Money comes in as income (by
 * category), uncategorized money in, refunds that outran a kind's spending, money taken back out of savings
 * categories, and, when more went out than came in, from balances. It goes to bills (fixed), everyday spending
 * (variable), uncategorized spending, savings categories, income paid back, and what was left over. Built from the
 * same rule as the Cash flow report (`classifyFlows`), so the two always agree:
 *   income sources − income paid back + uncategorized in = income;
 *   bills + everyday + uncategorized out − refunds = spending;
 *   set aside − from savings = savings;
 *   left over − from balances = net − savings, and the two sides are equal.
 */

export type FlowRole =
  | "income"
  | "uncategorizedIn"
  | "refunds"
  | "fromSavings"
  | "fromBalances"
  | "bills"
  | "everyday"
  | "uncategorizedOut"
  | "setAside"
  | "paidBack"
  | "leftOver";

export interface FlowNode {
  key: string;
  label: string;
  role: FlowRole;
  cents: Cents;
}

export interface MoneyFlow {
  /** Biggest first, the balancing "From balances" last. */
  sources: FlowNode[];
  /** In a fixed order: bills, everyday, uncategorized, set aside, paid back, left over. */
  targets: FlowNode[];
  /** Either side's total. */
  total: Cents;
  /** The Cash flow report's figures for the same flows. */
  incomeCents: Cents;
  expenseCents: Cents;
  savingsCents: Cents;
  netCents: Cents;
}

export interface FlowLabel {
  key: string;
  label: string;
}

/** Income categories shown by name; the rest pool into "Other income". */
export const FLOW_INCOME_SOURCES = 5;

const TARGET_ORDER: FlowRole[] = ["bills", "everyday", "uncategorizedOut", "setAside", "paidBack", "leftOver"];

export function moneyFlow(
  flows: CategoryFlow[],
  kindOf: (categoryId: string | null) => CategoryGroupKind | null,
  /** A category's row in reports (`rowIdentity`): other members' personal ones pool under one masked key. */
  labelOf: (categoryId: string | null) => FlowLabel,
  maxIncomeSources = FLOW_INCOME_SOURCES,
): MoneyFlow {
  const income = new Map<string, FlowNode>();
  let uncategorizedIn = 0;
  let fixed = 0;
  let variable = 0;
  let uncategorizedOut = 0;
  let savings = 0;
  for (const f of flows) {
    const kind = kindOf(f.categoryId);
    if (kind === "income") {
      const { key, label } = labelOf(f.categoryId);
      const node = income.get(key) ?? { key: `income:${key}`, label, role: "income" as const, cents: 0 };
      node.cents += f.net;
      income.set(key, node);
    } else if (kind === "fixed") fixed -= f.net;
    else if (kind === "variable") variable -= f.net;
    else if (kind === "savings") savings -= f.net;
    else {
      uncategorizedIn += f.inflow;
      uncategorizedOut -= f.outflow;
    }
  }

  const sources: FlowNode[] = [];
  const targets: FlowNode[] = [];
  const earned = [...income.values()].filter((n) => n.cents > 0).sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label));
  const named = earned.length > maxIncomeSources ? earned.slice(0, maxIncomeSources - 1) : earned;
  sources.push(...named);
  const rest = earned.slice(named.length);
  if (rest.length) sources.push({ key: "income:other", label: "Other income", role: "income", cents: sumCents(rest.map((n) => n.cents)) });
  const paidBack = -sumCents([...income.values()].filter((n) => n.cents < 0).map((n) => n.cents));
  if (paidBack > 0) targets.push({ key: "paidBack", label: "Income paid back", role: "paidBack", cents: paidBack });
  if (uncategorizedIn > 0) sources.push({ key: "uncategorizedIn", label: "Uncategorized money in", role: "uncategorizedIn", cents: uncategorizedIn });

  // A kind with more refunded than spent brings money in rather than taking it.
  const spend = (key: "bills" | "everyday", label: string, cents: Cents) => {
    if (cents > 0) targets.push({ key, label, role: key, cents });
    else if (cents < 0) sources.push({ key: `refunds:${key}`, label: `${label} refunds`, role: "refunds", cents: -cents });
  };
  spend("bills", "Bills", fixed);
  spend("everyday", "Everyday spending", variable);
  if (uncategorizedOut > 0) targets.push({ key: "uncategorizedOut", label: "Uncategorized spending", role: "uncategorizedOut", cents: uncategorizedOut });
  if (savings > 0) targets.push({ key: "setAside", label: "Set aside", role: "setAside", cents: savings });
  else if (savings < 0) sources.push({ key: "fromSavings", label: "From savings", role: "fromSavings", cents: -savings });

  sources.sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label));
  const inTotal = sumCents(sources.map((n) => n.cents));
  const outTotal = sumCents(targets.map((n) => n.cents));
  if (inTotal > outTotal) targets.push({ key: "leftOver", label: "Left over", role: "leftOver", cents: inTotal - outTotal });
  else if (outTotal > inTotal) sources.push({ key: "fromBalances", label: "From balances", role: "fromBalances", cents: outTotal - inTotal });
  targets.sort((a, b) => TARGET_ORDER.indexOf(a.role) - TARGET_ORDER.indexOf(b.role));

  const t = classifyFlows(flows.map((f) => ({ kind: kindOf(f.categoryId), inflow: f.inflow, outflow: f.outflow })));
  return {
    sources,
    targets,
    total: Math.max(inTotal, outTotal),
    incomeCents: t.incomeCents,
    expenseCents: t.expenseCents,
    savingsCents: t.savingsCents,
    netCents: t.incomeCents - t.expenseCents,
  };
}
