"use server";

import { and, count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, getHousehold, listAccessibleAccounts, requireSession, type AuthContext } from "@/lib/auth/dal";
import { ownRetirementPlans } from "@/lib/data/retirement";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { retirementPlans } from "@/lib/db/schema";
import { PLAN_NAME_MAX, planProblem, planSchema, retirementAccountsOf, RETIREMENT_PLANS_MAX } from "@/lib/finance/retirement";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

/**
 * Retirement scenarios in Planning. Each belongs to the person who saved it: another member's is "unknown" here,
 * whatever the role, and a plan can only start from accounts its owner sees.
 */

async function ownPlan(auth: AuthContext, id: string) {
  const [row] = await db
    .select({ id: retirementPlans.id })
    .from(retirementPlans)
    .where(and(eq(retirementPlans.id, z.uuid().parse(id)), ownRetirementPlans(auth)));
  if (!row) throw new AuthorizationError("Unknown plan.");
  return row;
}

const saveSchema = z.object({ id: z.uuid().nullable().optional(), name: z.string().max(500), plan: planSchema });

export type RetirementPlanInput = z.input<typeof saveSchema>;

/** Save a scenario, or change one (`id`). */
export async function saveRetirementPlanAction(input: RetirementPlanInput, saveId?: string) {
  return runSave(input?.id ? undefined : saveId, input, async () => {
    const auth = await requireSession();
    const d = saveSchema.parse(input);
    const existing = d.id ? await ownPlan(auth, d.id) : null;
    const household = await getHousehold(auth.user.householdId);
    const thisYear = Number(todayISO(household.timezone).slice(0, 4));

    const name = d.name.replace(/\s+/g, " ").trim();
    if (!name) throw new UserFacingError("Give it a name.");
    if (name.length > PLAN_NAME_MAX) throw new UserFacingError(`Keep the name under ${PLAN_NAME_MAX} characters.`);
    const problem = planProblem(d.plan, thisYear);
    if (problem) throw new UserFacingError(problem);
    const visible = new Set(retirementAccountsOf(await listAccessibleAccounts(auth, "all"), household.baseCurrency).map((a) => a.id));
    if (d.plan.accountIds.some((id) => !visible.has(id))) throw new UserFacingError("One of the accounts isn't here any more. Pick again.");
    const plan = { ...d.plan, accountIds: [...new Set(d.plan.accountIds)] };

    if (existing) {
      await db
        .update(retirementPlans)
        .set({ name, plan, updatedAt: new Date() })
        .where(and(eq(retirementPlans.id, existing.id), ownRetirementPlans(auth)));
      revalidatePath("/planning/retirement");
      return { id: existing.id };
    }
    const [{ n }] = await db.select({ n: count() }).from(retirementPlans).where(ownRetirementPlans(auth));
    if (n >= RETIREMENT_PLANS_MAX) throw new UserFacingError(`That's ${RETIREMENT_PLANS_MAX} plans already. Change or remove one first.`);
    const [row] = await db
      .insert(retirementPlans)
      .values({ householdId: auth.user.householdId, ownerUserId: auth.user.id, name, plan })
      .returning({ id: retirementPlans.id });
    revalidatePath("/planning/retirement");
    return { id: row.id };
  });
}

export async function deleteRetirementPlanAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const row = await ownPlan(auth, input.id);
    await db.delete(retirementPlans).where(and(eq(retirementPlans.id, row.id), ownRetirementPlans(auth)));
    revalidatePath("/planning/retirement");
    return null;
  });
}
