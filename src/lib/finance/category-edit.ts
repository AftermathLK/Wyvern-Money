import type { CategoryGroupKind } from "@/lib/db/schema";

/**
 * Names and groups of categories people create or rename (plain module, browser + server, so the
 * form and the server action check the same way).
 */

export const CATEGORY_NAME_MAX = 60;

/** What a group's kind means for the budget (Safe-to-Spend counts income against the other three). */
export const GROUP_KINDS: { kind: CategoryGroupKind; label: string; hint: string }[] = [
  { kind: "income", label: "Income", hint: "Money coming in: pay, interest, refunds you count as income." },
  { kind: "fixed", label: "Fixed bills", hint: "About the same every month: rent, insurance, subscriptions." },
  { kind: "variable", label: "Variable spending", hint: "Changes month to month: groceries, dining, shopping." },
  { kind: "savings", label: "Savings & sinking funds", hint: "Money set aside: emergency fund, vacation, investing." },
];

export const GROUP_KIND_LABEL: Record<CategoryGroupKind, string> = Object.fromEntries(
  GROUP_KINDS.map((k) => [k.kind, k.label]),
) as Record<CategoryGroupKind, string>;

/** Trimmed, inner whitespace collapsed. */
export function cleanCategoryName(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

/**
 * Why a name can't be used, or null. `siblings` are the other names in the same group (a rename
 * passes the group's names without its own): two categories of one group can't share a name,
 * whatever the capitals.
 */
export function categoryNameProblem(name: string, siblings: string[], what = "category"): string | null {
  const clean = cleanCategoryName(name);
  if (!clean) return "Enter a name.";
  if (clean.length > CATEGORY_NAME_MAX) return `Keep the name under ${CATEGORY_NAME_MAX} characters.`;
  const key = clean.toLocaleLowerCase();
  if (siblings.some((s) => cleanCategoryName(s).toLocaleLowerCase() === key)) {
    return what === "group" ? `There's already a group called ${clean}.` : `There's already a category called ${clean} in this group.`;
  }
  return null;
}

/** The colour new categories take, as the starter ones: by group kind, personal ones rose. */
export function defaultCategoryColor(kind: CategoryGroupKind, scope: "family" | "personal"): string {
  if (scope === "personal") return "rose";
  return { income: "emerald", fixed: "sky", variable: "amber", savings: "violet" }[kind];
}

/** Savings categories keep what's left from month to month by default, like the starter ones. */
export function defaultBudgetMode(kind: CategoryGroupKind): "monthly_reset" | "rollover_envelope" {
  return kind === "savings" ? "rollover_envelope" : "monthly_reset";
}
