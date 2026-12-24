"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, getHousehold, getScope, requireSession, type AuthContext } from "@/lib/auth/dal";
import { getBudgetMonth } from "@/lib/data/budget";
import { addMonths, isISOMonth, monthStart, todayISO, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { budgetAllocations, categories } from "@/lib/db/schema";
import { parseMoneyToCents, type Cents } from "@/lib/money";
import { runAction, UserFacingError } from "./result";

const MAX_TARGET_CENTS = 100_000_000_00; // $100M sanity cap
const monthSchema = z.string().refine((v) => isISOMonth(v), "Invalid month");

/** Family categories: any household member. Personal categories: their owner only. */
async function requireBudgetableCategory(auth: AuthContext, categoryId: string) {
  const cat = await db.query.categories.findFirst({
    where: and(eq(categories.id, categoryId), eq(categories.householdId, auth.user.householdId)),
  });
  // Another member's personal one is never confirmed to exist.
  if (!cat || (cat.scope === "personal" && cat.ownerUserId !== auth.user.id)) throw new AuthorizationError("Unknown category.");
  return cat;
}

async function upsertTargets(auth: AuthContext, month: ISOMonth, targets: { categoryId: string; cents: Cents }[]) {
  if (!targets.length) return;
  await db
    .insert(budgetAllocations)
    .values(
      targets.map((t) => ({
        householdId: auth.user.householdId,
        categoryId: t.categoryId,
        month: monthStart(month),
        budgetedCents: t.cents,
        updatedByUserId: auth.user.id,
      })),
    )
    .onConflictDoUpdate({
      target: [budgetAllocations.categoryId, budgetAllocations.month],
      set: {
        budgetedCents: sql`excluded.budgeted_cents`,
        updatedByUserId: auth.user.id,
        updatedAt: new Date(),
      },
    });
}

function done() {
  revalidatePath("/budget");
  revalidatePath("/overview");
}

const targetSchema = z.object({
  categoryId: z.uuid(),
  month: monthSchema,
  amount: z.string().trim().max(20),
});

/** Inline edit of one category's monthly target. */
export async function setBudgetTargetAction(input: z.input<typeof targetSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = targetSchema.parse(input);
    const cents = d.amount === "" ? 0 : parseMoneyToCents(d.amount);
    if (cents === null) throw new UserFacingError("Enter an amount like 450 or 450.00.");
    if (cents < 0) throw new UserFacingError("Targets can't be negative.");
    if (cents > MAX_TARGET_CENTS) throw new UserFacingError("That target is too large.");
    await requireBudgetableCategory(auth, d.categoryId);
    await upsertTargets(auth, d.month, [{ categoryId: d.categoryId, cents }]);
    done();
    return { cents };
  });
}

const autofillSchema = z.object({
  month: monthSchema,
  /** "empty" fills only categories without a target; "all" overwrites every visible one. */
  mode: z.enum(["empty", "all"]),
});

/** One-click "Auto-fill from 3-month average" for every category visible in the current scope. */
export async function autofillBudgetAction(input: z.input<typeof autofillSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = autofillSchema.parse(input);
    const [household, scope] = await Promise.all([getHousehold(auth.user.householdId), getScope()]);
    const data = await getBudgetMonth(auth, scope, d.month, todayISO(household?.timezone));
    const targets = data.groups
      .flatMap((g) => g.rows)
      .filter((r) => r.avg3 > 0 && r.avg3 !== r.budgeted && (d.mode === "all" || r.budgeted === 0))
      .map((r) => ({ categoryId: r.categoryId, cents: r.avg3 }));
    await upsertTargets(auth, d.month, targets);
    done();
    return { updated: targets.length };
  });
}

const copySchema = z.object({ month: monthSchema });

/** Copy the previous month's targets into this month (only where this month has none yet). */
export async function copyPreviousTargetsAction(input: z.input<typeof copySchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = copySchema.parse(input);
    const [household, scope] = await Promise.all([getHousehold(auth.user.householdId), getScope()]);
    const today = todayISO(household?.timezone);
    const [current, previous] = await Promise.all([
      getBudgetMonth(auth, scope, d.month, today),
      getBudgetMonth(auth, scope, addMonths(d.month, -1), today),
    ]);
    const empty = new Set(current.groups.flatMap((g) => g.rows).filter((r) => r.budgeted === 0).map((r) => r.categoryId));
    const targets = previous.groups
      .flatMap((g) => g.rows)
      .filter((r) => r.budgeted > 0 && empty.has(r.categoryId))
      .map((r) => ({ categoryId: r.categoryId, cents: r.budgeted }));
    await upsertTargets(auth, d.month, targets);
    done();
    return { updated: targets.length };
  });
}

const modeSchema = z.object({
  categoryId: z.uuid(),
  mode: z.enum(["monthly_reset", "rollover_envelope"]),
});

/** Switch a category between monthly_reset and rollover_envelope. */
export async function setCategoryBudgetModeAction(input: z.input<typeof modeSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = modeSchema.parse(input);
    await requireBudgetableCategory(auth, d.categoryId);
    await db.update(categories).set({ budgetMode: d.mode, updatedAt: new Date() }).where(eq(categories.id, d.categoryId));
    done();
    return null;
  });
}

const clearSchema = z.object({ month: monthSchema, categoryIds: z.array(z.uuid()).min(1).max(500) });

/** Reset targets of the given categories to zero for one month. */
export async function clearBudgetTargetsAction(input: z.input<typeof clearSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = clearSchema.parse(input);
    const ids = [...new Set(d.categoryIds)];
    for (const id of ids) await requireBudgetableCategory(auth, id);
    await db
      .update(budgetAllocations)
      .set({ budgetedCents: 0, updatedByUserId: auth.user.id, updatedAt: new Date() })
      .where(and(inArray(budgetAllocations.categoryId, ids), eq(budgetAllocations.month, monthStart(d.month))));
    done();
    return null;
  });
}
