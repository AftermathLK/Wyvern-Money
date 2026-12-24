import type { DbOrTx } from "@/lib/db";
import { categories, categoryGroups, type BudgetMode, type CategoryGroupKind } from "@/lib/db/schema";

interface CategorySpec {
  name: string;
  icon: string;
  color: string;
  mode?: BudgetMode;
}

interface GroupSpec {
  name: string;
  kind: CategoryGroupKind;
  categories: CategorySpec[];
}

/** Family-wide starter categories (the four canonical groups). */
export const FAMILY_GROUPS: GroupSpec[] = [
  {
    name: "Income",
    kind: "income",
    categories: [
      { name: "Paychecks", icon: "briefcase", color: "emerald" },
      { name: "Interest & Dividends", icon: "percent", color: "emerald" },
      { name: "Other Income", icon: "hand-coins", color: "emerald" },
    ],
  },
  {
    name: "Fixed Bills",
    kind: "fixed",
    categories: [
      { name: "Mortgage & Rent", icon: "house", color: "sky" },
      { name: "Utilities", icon: "zap", color: "sky" },
      { name: "Internet & Phone", icon: "wifi", color: "sky" },
      { name: "Insurance", icon: "shield", color: "sky" },
      { name: "Childcare & Education", icon: "graduation-cap", color: "sky" },
      { name: "Subscriptions", icon: "repeat", color: "sky" },
      { name: "Loan Payments", icon: "landmark", color: "sky" },
    ],
  },
  {
    name: "Variable Spending",
    kind: "variable",
    categories: [
      { name: "Groceries", icon: "shopping-basket", color: "amber" },
      { name: "Dining Out", icon: "utensils", color: "amber" },
      { name: "Gas & Transport", icon: "car", color: "amber" },
      { name: "Household & Home", icon: "sofa", color: "amber" },
      { name: "Health & Medical", icon: "heart-pulse", color: "amber" },
      { name: "Shopping", icon: "shopping-bag", color: "amber" },
      { name: "Entertainment", icon: "clapperboard", color: "amber" },
      { name: "Travel", icon: "plane", color: "amber" },
      { name: "Gifts & Donations", icon: "gift", color: "amber" },
      { name: "Pets", icon: "paw-print", color: "amber" },
      { name: "Fees & Charges", icon: "receipt", color: "amber" },
    ],
  },
  {
    name: "Savings & Sinking Funds",
    kind: "savings",
    categories: [
      { name: "Emergency Fund", icon: "life-buoy", color: "violet", mode: "rollover_envelope" },
      { name: "Vacation Fund", icon: "palmtree", color: "violet", mode: "rollover_envelope" },
      { name: "Home Maintenance", icon: "hammer", color: "violet", mode: "rollover_envelope" },
      { name: "Car Replacement", icon: "car-front", color: "violet", mode: "rollover_envelope" },
      { name: "Investing", icon: "trending-up", color: "violet", mode: "rollover_envelope" },
    ],
  },
];

/** Per-user personal allowance envelopes. */
export const PERSONAL_CATEGORIES: CategorySpec[] = [
  { name: "Fun Money", icon: "sparkles", color: "rose", mode: "rollover_envelope" },
  { name: "Personal Care", icon: "scissors", color: "rose" },
  { name: "Hobbies", icon: "palette", color: "rose", mode: "rollover_envelope" },
];

export type CreatedCategoryMap = Map<string, string>; // "Group/Category" or "personal:<userId>/Category" -> id

/** Create the family groups/categories and personal allowance groups. Returns a lookup map. */
export async function createDefaultCategories(
  tx: DbOrTx,
  householdId: string,
  members: { id: string; displayName: string }[],
): Promise<CreatedCategoryMap> {
  const map: CreatedCategoryMap = new Map();
  let groupOrder = 0;
  for (const group of FAMILY_GROUPS) {
    const [g] = await tx
      .insert(categoryGroups)
      .values({ householdId, name: group.name, kind: group.kind, scope: "family", sortOrder: groupOrder++, isSystem: true })
      .returning({ id: categoryGroups.id });
    const rows = await tx
      .insert(categories)
      .values(
        group.categories.map((c, i) => ({
          householdId,
          groupId: g.id,
          name: c.name,
          icon: c.icon,
          color: c.color,
          scope: "family" as const,
          budgetMode: c.mode ?? "monthly_reset",
          sortOrder: i,
        })),
      )
      .returning({ id: categories.id, name: categories.name });
    for (const r of rows) map.set(`${group.name}/${r.name}`, r.id);
  }
  for (const member of members) {
    await createPersonalCategories(tx, householdId, member, groupOrder++, map);
  }
  return map;
}

export async function createPersonalCategories(
  tx: DbOrTx,
  householdId: string,
  member: { id: string; displayName: string },
  sortOrder: number,
  map: CreatedCategoryMap = new Map(),
) {
  const [g] = await tx
    .insert(categoryGroups)
    .values({
      householdId,
      name: `${member.displayName}'s Allowance`,
      kind: "variable",
      scope: "personal",
      ownerUserId: member.id,
      sortOrder,
      isSystem: true,
    })
    .returning({ id: categoryGroups.id });
  const rows = await tx
    .insert(categories)
    .values(
      PERSONAL_CATEGORIES.map((c, i) => ({
        householdId,
        groupId: g.id,
        name: c.name,
        icon: c.icon,
        color: c.color,
        scope: "personal" as const,
        ownerUserId: member.id,
        budgetMode: c.mode ?? "monthly_reset",
        sortOrder: i,
      })),
    )
    .returning({ id: categories.id, name: categories.name });
  for (const r of rows) map.set(`personal:${member.id}/${r.name}`, r.id);
  return map;
}
