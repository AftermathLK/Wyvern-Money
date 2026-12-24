import "server-only";
import { sql } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import type { BudgetMode, CategoryGroupKind } from "@/lib/db/schema";

/**
 * The Categories page: family groups and the caller's own personal groups, with what uses each
 * category *as far as the caller can see* (their accessible accounts, family rules and their own).
 * Other members' personal groups and categories never appear here.
 */

export interface CategoryRowView {
  id: string;
  name: string;
  groupId: string;
  scope: "family" | "personal";
  isHidden: boolean;
  budgetMode: BudgetMode;
  /** Transactions (or split lines) in accounts the caller can see. */
  transactions: number;
  /** Family rules and the caller's own rules that set it. */
  rules: number;
}

export interface CategoryGroupView {
  id: string;
  name: string;
  kind: CategoryGroupKind;
  scope: "family" | "personal";
  isSystem: boolean;
  categories: CategoryRowView[];
}

export interface CategoryGroupChoice {
  id: string;
  name: string;
  kind: CategoryGroupKind;
  scope: "family" | "personal";
}

/** Groups the caller may add categories to: family ones and their own personal ones. */
export async function listCategoryGroupChoices(auth: AuthContext): Promise<CategoryGroupChoice[]> {
  const rows = await db.execute<{ id: string; name: string; kind: CategoryGroupKind; scope: "family" | "personal" }>(sql`
    select id, name, kind, scope from category_groups
    where household_id = ${auth.user.householdId}::uuid
      and (scope = 'family' or owner_user_id = ${auth.user.id}::uuid)
    order by sort_order, name
  `);
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, scope: r.scope }));
}

export async function getCategoriesPageData(auth: AuthContext): Promise<{ groups: CategoryGroupView[] }> {
  const me = auth.user.id;
  const householdId = auth.user.householdId;
  const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: true });
  const accountIds = accounts.map((a) => a.id);

  const [groups, cats, txUse, ruleUse] = await Promise.all([
    db.execute<{ id: string; name: string; kind: CategoryGroupKind; scope: "family" | "personal"; is_system: boolean }>(sql`
      select id, name, kind, scope, is_system from category_groups
      where household_id = ${householdId}::uuid and (scope = 'family' or owner_user_id = ${me}::uuid)
      order by sort_order, name
    `),
    db.execute<{ id: string; name: string; group_id: string; scope: "family" | "personal"; is_hidden: boolean; budget_mode: BudgetMode }>(sql`
      select id, name, group_id, scope, is_hidden, budget_mode from categories
      where household_id = ${householdId}::uuid and (scope = 'family' or owner_user_id = ${me}::uuid)
      order by sort_order, name
    `),
    accountIds.length
      ? db.execute<{ category_id: string; n: number }>(sql`
          select category_id, count(*)::int as n from (
            select t.category_id from transactions t
            where t.account_id in (${sql.join(accountIds.map((id) => sql`${id}::uuid`), sql`, `)})
              and t.category_id is not null and not t.is_split
            union all
            select s.category_id from transaction_splits s join transactions t on t.id = s.transaction_id
            where t.account_id in (${sql.join(accountIds.map((id) => sql`${id}::uuid`), sql`, `)})
              and s.category_id is not null
          ) used group by category_id
        `)
      : Promise.resolve([] as { category_id: string; n: number }[]),
    db.execute<{ category_id: string; n: number }>(sql`
      select c.category_id, count(distinct r.id)::int as n
      from rules r
      cross join lateral (
        select r.actions->>'setCategoryId' as category_id
        union all
        select p->>'categoryId' from jsonb_array_elements(
          case when jsonb_typeof(r.actions->'split'->'parts') = 'array' then r.actions->'split'->'parts' else '[]'::jsonb end
        ) p
        union all
        select r.actions->'split'->>'restCategoryId'
      ) c
      where r.household_id = ${householdId}::uuid and (r.scope = 'family' or r.owner_user_id = ${me}::uuid)
        and c.category_id is not null
      group by 1
    `),
  ]);

  const txCount = new Map(txUse.map((r) => [r.category_id, Number(r.n)]));
  const ruleCount = new Map(ruleUse.map((r) => [r.category_id, Number(r.n)]));
  const byGroup = new Map<string, CategoryRowView[]>();
  for (const c of cats) {
    const list = byGroup.get(c.group_id) ?? [];
    list.push({
      id: c.id,
      name: c.name,
      groupId: c.group_id,
      scope: c.scope,
      isHidden: c.is_hidden,
      budgetMode: c.budget_mode,
      transactions: txCount.get(c.id) ?? 0,
      rules: ruleCount.get(c.id) ?? 0,
    });
    byGroup.set(c.group_id, list);
  }
  return {
    groups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      kind: g.kind,
      scope: g.scope,
      isSystem: g.is_system,
      categories: byGroup.get(g.id) ?? [],
    })),
  };
}
