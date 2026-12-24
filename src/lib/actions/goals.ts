"use server";

import { and, eq, notInArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, getHousehold, listAccessibleAccounts, requireSession, type AuthContext } from "@/lib/auth/dal";
import { getCategoryIndex } from "@/lib/data/reports";
import { addMonths, isISODate, isISOMonth, monthStart, todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { categories, goalAccounts, goals } from "@/lib/db/schema";
import { GOAL_ACCOUNT_CLASSES, GOAL_ACCOUNTS_MAX, GOAL_AMOUNT_MAX, GOAL_NAME_MAX } from "@/lib/finance/goals";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

/**
 * Goals and sinking funds. Family goals belong to the household: any member may add, edit, archive or
 * delete them, and they may follow only shared accounts and family categories. Personal goals only
 * their owner; another member's personal goal is "unknown" here, never confirmed to exist.
 */

function done(budgetToo = false) {
  revalidatePath("/planning/goals");
  if (budgetToo) {
    revalidatePath("/budget");
    revalidatePath("/budget/categories");
  }
}

type GoalRow = typeof goals.$inferSelect;

async function editableGoal(auth: AuthContext, id: string): Promise<GoalRow> {
  const g = await db.query.goals.findFirst({ where: and(eq(goals.id, z.uuid().parse(id)), eq(goals.householdId, auth.user.householdId)) });
  if (!g || (g.scope === "personal" && g.ownerUserId !== auth.user.id)) throw new AuthorizationError("Unknown goal.");
  return g;
}

const money = z.number().int().min(1).max(GOAL_AMOUNT_MAX);

const goalSchema = z.object({
  name: z.string().max(500),
  /** Only read when creating: a goal keeps the scope it was made with. */
  scope: z.enum(["family", "personal"]),
  tracking: z.enum(["accounts", "category", "manual"]),
  targetCents: money,
  targetMonth: z.string().refine((v) => isISOMonth(v), "Pick a month").nullable(),
  repeatMonths: z.number().int().min(1).max(120).nullable(),
  monthlyCents: money.nullable(),
  accountIds: z.array(z.uuid()).max(GOAL_ACCOUNTS_MAX),
  countFrom: z.string().refine((v) => isISODate(v), "Pick a day").nullable(),
  categoryId: z.uuid().nullable(),
  manualCents: z.number().int().min(0).max(GOAL_AMOUNT_MAX).nullable(),
});

export type GoalInput = z.input<typeof goalSchema>;

function cleanName(raw: string): string {
  const name = raw.replace(/\s+/g, " ").trim();
  if (!name) throw new UserFacingError("Give the goal a name.");
  if (name.length > GOAL_NAME_MAX) throw new UserFacingError(`Keep the name under ${GOAL_NAME_MAX} characters.`);
  return name;
}

interface Checked {
  name: string;
  values: Pick<GoalRow, "tracking" | "targetCents" | "targetMonth" | "repeatMonths" | "monthlyCents" | "countFrom" | "categoryId" | "manualCents">;
  accountIds: string[];
  switchToRollover: string | null;
}

/** Everything a goal may hold, checked against what this person can see and the goal's scope. */
async function checkGoal(auth: AuthContext, d: z.output<typeof goalSchema>, scope: "family" | "personal", keptAccountIds: string[]): Promise<Checked> {
  const household = await getHousehold(auth.user.householdId);
  const today = todayISO(household.timezone);
  const thisMonth = today.slice(0, 7);
  const name = cleanName(d.name);
  if (d.targetMonth && (d.targetMonth < "2000-01" || d.targetMonth > addMonths(thisMonth, 1200))) throw new UserFacingError("Pick a month within the next 100 years.");
  if (d.repeatMonths && !d.targetMonth) throw new UserFacingError("A goal that repeats needs a month.");

  let accountIds: string[] = [];
  let categoryId: string | null = null;
  let countFrom: string | null = null;
  let manualCents: number | null = null;
  let switchToRollover: string | null = null;

  if (d.countFrom && (d.countFrom > today || d.countFrom < "2000-01-01")) throw new UserFacingError("Pick a start day that isn't in the future.");

  if (d.tracking === "accounts") {
    const visible = new Map((await listAccessibleAccounts(auth, "all")).map((a) => [a.id, a]));
    for (const id of new Set(d.accountIds)) {
      const a = visible.get(id);
      if (!a || !GOAL_ACCOUNT_CLASSES.has(a.accountClass)) throw new UserFacingError("Unknown account.");
      if (scope === "family" && a.visibility !== "shared") {
        throw new UserFacingError(`${a.customName || a.name} is personal: a family goal can follow only shared accounts.`);
      }
      if (a.foreign) throw new UserFacingError(`${a.customName || a.name} is in ${a.currency}: a goal can follow only accounts in the household's currency.`);
      accountIds.push(id);
    }
    // Links to accounts this person can't see (another member's, since made personal) stay as they are.
    accountIds = [...new Set([...accountIds, ...keptAccountIds])];
    if (!accountIds.length) throw new UserFacingError("Pick at least one account.");
    countFrom = d.countFrom;
  } else if (d.tracking === "category") {
    const c = d.categoryId ? (await getCategoryIndex(auth)).get(d.categoryId) : undefined;
    if (!c || !c.mine || c.groupKind === "income") throw new UserFacingError("Pick a spending or savings category.");
    if (scope === "family" && c.scope !== "family") throw new UserFacingError("A family goal can follow only family categories.");
    categoryId = c.id;
    if (c.budgetMode !== "rollover_envelope") switchToRollover = c.id;
  } else {
    manualCents = d.manualCents ?? 0;
  }

  return {
    name,
    values: {
      tracking: d.tracking,
      targetCents: d.targetCents,
      targetMonth: d.targetMonth ? monthStart(d.targetMonth) : null,
      repeatMonths: d.targetMonth ? d.repeatMonths : null,
      monthlyCents: d.monthlyCents,
      countFrom,
      categoryId,
      manualCents,
    },
    accountIds,
    switchToRollover,
  };
}

/**
 * Add a goal, or change one (`id`). Following a category turns on its budget rollover, so what isn't
 * spent builds up month to month (the Budget page shows the same balance as "available").
 */
export async function saveGoalAction(input: { id?: string | null; goal: GoalInput }, saveId?: string) {
  return runSave(input?.id ? undefined : saveId, input, async () => {
    const auth = await requireSession();
    const d = goalSchema.parse(input.goal);
    const existing = input.id ? await editableGoal(auth, input.id) : null;
    const scope = existing?.scope ?? d.scope;

    // On an edit, keep links to accounts the editor can't see: they aren't theirs to drop.
    let kept: string[] = [];
    if (existing && d.tracking === "accounts") {
      const links = await db.select({ accountId: goalAccounts.accountId }).from(goalAccounts).where(eq(goalAccounts.goalId, existing.id));
      const visible = new Set((await listAccessibleAccounts(auth, "all")).map((a) => a.id));
      kept = links.map((l) => l.accountId).filter((id) => !visible.has(id));
    }
    const c = await checkGoal(auth, d, scope, kept);

    const id = await db.transaction(async (tx) => {
      let goalId: string;
      if (existing) {
        goalId = existing.id;
        await tx
          .update(goals)
          .set({ name: c.name, ...c.values, updatedAt: new Date() })
          .where(eq(goals.id, goalId));
      } else {
        const [{ next }] = await tx
          .select({ next: sql<number>`coalesce(max(${goals.sortOrder}), -1)::int + 1` })
          .from(goals)
          .where(eq(goals.householdId, auth.user.householdId));
        const [row] = await tx
          .insert(goals)
          .values({
            householdId: auth.user.householdId,
            scope,
            ownerUserId: scope === "personal" ? auth.user.id : null,
            createdByUserId: auth.user.id,
            name: c.name,
            ...c.values,
            sortOrder: Number(next),
          })
          .returning({ id: goals.id });
        goalId = row.id;
      }
      const drop = c.accountIds.length
        ? and(eq(goalAccounts.goalId, goalId), notInArray(goalAccounts.accountId, c.accountIds))
        : eq(goalAccounts.goalId, goalId);
      await tx.delete(goalAccounts).where(drop);
      if (c.accountIds.length) {
        await tx
          .insert(goalAccounts)
          .values(c.accountIds.map((accountId) => ({ goalId, accountId })))
          .onConflictDoNothing();
      }
      if (c.switchToRollover) {
        await tx
          .update(categories)
          .set({ budgetMode: "rollover_envelope", updatedAt: new Date() })
          .where(and(eq(categories.id, c.switchToRollover), eq(categories.householdId, auth.user.householdId)));
      }
      return goalId;
    });
    done(!!c.switchToRollover);
    return { id, rolloverOn: !!c.switchToRollover };
  });
}

/** Mark a goal done (archived: kept and listed apart) or bring it back. */
export async function archiveGoalAction(input: { id: string; archived: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const g = await editableGoal(auth, input.id);
    await db
      .update(goals)
      .set({ archivedAt: z.boolean().parse(input.archived) ? new Date() : null, updatedAt: new Date() })
      .where(eq(goals.id, g.id));
    done();
    return null;
  });
}

/** Delete a goal. Its accounts and category are untouched. */
export async function deleteGoalAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const g = await editableGoal(auth, input.id);
    await db.delete(goals).where(eq(goals.id, g.id));
    done();
    return null;
  });
}

