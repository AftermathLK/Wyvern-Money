"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, requireSession, type AuthContext } from "@/lib/auth/dal";
import { listCategoryGroupChoices, type CategoryGroupChoice } from "@/lib/data/categories";
import { db } from "@/lib/db";
import { categories, categoryGroups } from "@/lib/db/schema";
import {
  categoryNameProblem,
  cleanCategoryName,
  defaultBudgetMode,
  defaultCategoryColor,
} from "@/lib/finance/category-edit";
import { runAction, UserFacingError } from "./result";

/**
 * Categories and their groups. Family ones are shared by the household, so any member may add,
 * rename, move or hide them (as anyone may budget them); personal ones only their owner. Another
 * member's personal group or category is "unknown" here, never confirmed to exist.
 */

const KINDS = ["income", "fixed", "variable", "savings"] as const;

function done() {
  for (const p of ["/budget", "/budget/categories", "/transactions", "/rules", "/reports", "/overview", "/recurring", "/import"]) {
    revalidatePath(p);
  }
}

type GroupRow = typeof categoryGroups.$inferSelect;
type CategoryRow = typeof categories.$inferSelect;

const mineOrFamily = (auth: AuthContext, row: { scope: "family" | "personal"; ownerUserId: string | null }) =>
  row.scope === "family" || row.ownerUserId === auth.user.id;

async function editableGroup(auth: AuthContext, id: string): Promise<GroupRow> {
  const g = await db.query.categoryGroups.findFirst({
    where: and(eq(categoryGroups.id, id), eq(categoryGroups.householdId, auth.user.householdId)),
  });
  if (!g || !mineOrFamily(auth, g)) throw new AuthorizationError("Unknown group.");
  return g;
}

async function editableCategory(auth: AuthContext, id: string): Promise<CategoryRow> {
  const c = await db.query.categories.findFirst({
    where: and(eq(categories.id, id), eq(categories.householdId, auth.user.householdId)),
  });
  if (!c || !mineOrFamily(auth, c)) throw new AuthorizationError("Unknown category.");
  return c;
}

async function namesInGroup(groupId: string, exceptId?: string): Promise<string[]> {
  const rows = await db
    .select({ name: categories.name })
    .from(categories)
    .where(exceptId ? and(eq(categories.groupId, groupId), ne(categories.id, exceptId)) : eq(categories.groupId, groupId));
  return rows.map((r) => r.name);
}

/** Group names the caller sees in one scope (family ones, or their own personal ones). */
async function groupNames(auth: AuthContext, scope: "family" | "personal", exceptId?: string): Promise<string[]> {
  const rows = await listCategoryGroupChoices(auth);
  return rows.filter((g) => g.scope === scope && g.id !== exceptId).map((g) => g.name);
}

function check(problem: string | null) {
  if (problem) throw new UserFacingError(problem);
}

const nameSchema = z.string().max(500);

/** Groups the caller may add a category to (for the "New category" form in any category picker). */
export async function listCategoryGroupsAction() {
  return runAction<CategoryGroupChoice[]>(async () => {
    const auth = await requireSession();
    return listCategoryGroupChoices(auth);
  });
}

const createSchema = z.object({ name: nameSchema, groupId: z.uuid() });

/** Add a category to a family group or one of the caller's personal groups. */
export async function createCategoryAction(input: z.input<typeof createSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = createSchema.parse(input);
    const group = await editableGroup(auth, d.groupId);
    const name = cleanCategoryName(d.name);
    check(categoryNameProblem(name, await namesInGroup(group.id)));
    const [{ next }] = await db
      .select({ next: sql<number>`coalesce(max(${categories.sortOrder}), -1)::int + 1` })
      .from(categories)
      .where(eq(categories.groupId, group.id));
    const [row] = await db
      .insert(categories)
      .values({
        householdId: auth.user.householdId,
        groupId: group.id,
        name,
        icon: "tag",
        color: defaultCategoryColor(group.kind, group.scope),
        scope: group.scope,
        ownerUserId: group.scope === "personal" ? auth.user.id : null,
        budgetMode: defaultBudgetMode(group.kind),
        sortOrder: Number(next),
      })
      .returning({ id: categories.id });
    done();
    return { id: row.id, name, groupName: group.name, scope: group.scope };
  });
}

const updateSchema = z.object({ id: z.uuid(), name: nameSchema, groupId: z.uuid() });

/** Rename a category and/or move it to another group of the same kind of ownership. */
export async function updateCategoryAction(input: z.input<typeof updateSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = updateSchema.parse(input);
    const cat = await editableCategory(auth, d.id);
    const group = d.groupId === cat.groupId ? await editableGroup(auth, cat.groupId) : await editableGroup(auth, d.groupId);
    if (group.scope !== cat.scope) {
      throw new UserFacingError(
        cat.scope === "family"
          ? "A family category can only move to another family group."
          : "A personal category can only move to another of your personal groups.",
      );
    }
    const name = cleanCategoryName(d.name);
    check(categoryNameProblem(name, await namesInGroup(group.id, cat.id)));
    const moving = group.id !== cat.groupId;
    let sortOrder = cat.sortOrder;
    if (moving) {
      const [{ next }] = await db
        .select({ next: sql<number>`coalesce(max(${categories.sortOrder}), -1)::int + 1` })
        .from(categories)
        .where(eq(categories.groupId, group.id));
      sortOrder = Number(next);
    }
    await db
      .update(categories)
      .set({ name, groupId: group.id, sortOrder, updatedAt: new Date() })
      .where(eq(categories.id, cat.id));
    done();
    return null;
  });
}

const hiddenSchema = z.object({ id: z.uuid(), hidden: z.boolean() });

/** Hide a category from pickers (transactions, rules and budgets that use it keep it), or show it again. */
export async function setCategoryHiddenAction(input: z.input<typeof hiddenSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = hiddenSchema.parse(input);
    const cat = await editableCategory(auth, d.id);
    await db.update(categories).set({ isHidden: d.hidden, updatedAt: new Date() }).where(eq(categories.id, cat.id));
    done();
    return null;
  });
}

/**
 * Delete a category nothing uses: no transaction or split line (in anyone's accounts), recurring bill,
 * rule or budget target. Otherwise it's refused without saying where it's used, and can be hidden.
 * Learned merchant memory pointing at it is dropped with it.
 */
export async function deleteCategoryAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const cat = await editableCategory(auth, id);
    await db.transaction(async (trx) => {
      await trx.execute(sql`select 1 from categories where id = ${cat.id}::uuid for update`);
      const [use] = await trx.execute<{ used: boolean }>(sql`
        select exists (select 1 from transactions where category_id = ${cat.id}::uuid)
            or exists (select 1 from transaction_splits where category_id = ${cat.id}::uuid)
            or exists (select 1 from recurring_series where category_id = ${cat.id}::uuid)
            or exists (
              select 1 from rules
              where actions->>'setCategoryId' = ${cat.id}
                 or actions->'split'->>'restCategoryId' = ${cat.id}
                 or actions->'split'->'parts' @> ${JSON.stringify([{ categoryId: cat.id }])}::jsonb
            )
            or exists (select 1 from budget_allocations where category_id = ${cat.id}::uuid and budgeted_cents <> 0)
          as used
      `);
      if (use?.used) {
        throw new UserFacingError(
          "This category is still used by transactions, rules, recurring bills or budget targets. Hide it instead: it stays on those but leaves the pickers.",
        );
      }
      await trx.execute(sql`delete from merchant_memory where category_id = ${cat.id}::uuid`);
      await trx.delete(categories).where(eq(categories.id, cat.id));
    });
    done();
    return null;
  });
}

const groupSchema = z.object({ name: nameSchema, kind: z.enum(KINDS), scope: z.enum(["family", "personal"]) });

/** Add a group: family (shared) or personal (only the caller sees it). */
export async function createCategoryGroupAction(input: z.input<typeof groupSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = groupSchema.parse(input);
    const name = cleanCategoryName(d.name);
    check(categoryNameProblem(name, await groupNames(auth, d.scope), "group"));
    const [{ next }] = await db
      .select({ next: sql<number>`coalesce(max(${categoryGroups.sortOrder}), -1)::int + 1` })
      .from(categoryGroups)
      .where(eq(categoryGroups.householdId, auth.user.householdId));
    const [row] = await db
      .insert(categoryGroups)
      .values({
        householdId: auth.user.householdId,
        name,
        kind: d.kind,
        scope: d.scope,
        ownerUserId: d.scope === "personal" ? auth.user.id : null,
        sortOrder: Number(next),
      })
      .returning({ id: categoryGroups.id });
    done();
    return { id: row.id };
  });
}

const groupUpdateSchema = z.object({ id: z.uuid(), name: nameSchema, kind: z.enum(KINDS) });

/** Rename a group or change what kind of money it holds (which moves its categories in the budget). */
export async function updateCategoryGroupAction(input: z.input<typeof groupUpdateSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = groupUpdateSchema.parse(input);
    const group = await editableGroup(auth, d.id);
    const name = cleanCategoryName(d.name);
    check(categoryNameProblem(name, await groupNames(auth, group.scope, group.id), "group"));
    await db
      .update(categoryGroups)
      .set({ name, kind: d.kind, updatedAt: new Date() })
      .where(eq(categoryGroups.id, group.id));
    done();
    return null;
  });
}

/** Delete an empty group the household added (the starter groups stay). */
export async function deleteCategoryGroupAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const group = await editableGroup(auth, id);
    if (group.isSystem) throw new UserFacingError("The starter groups can be renamed but not deleted.");
    await db.transaction(async (trx) => {
      await trx.execute(sql`select 1 from category_groups where id = ${group.id}::uuid for update`);
      const [{ n }] = await trx.execute<{ n: number }>(sql`select count(*)::int as n from categories where group_id = ${group.id}::uuid`);
      if (Number(n) > 0) throw new UserFacingError("Move or delete its categories first.");
      await trx.delete(categoryGroups).where(eq(categoryGroups.id, group.id));
    });
    done();
    return null;
  });
}
