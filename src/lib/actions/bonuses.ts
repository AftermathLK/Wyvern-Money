"use server";

import { and, count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, getHousehold, requireSession, type AuthContext } from "@/lib/auth/dal";
import { bonusPlaces, ownBonuses } from "@/lib/data/bonuses";
import { addMonths, isISOMonth, monthStart, todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { plannedBonuses } from "@/lib/db/schema";
import {
  BONUS_AMOUNT_MAX,
  BONUS_MAX_YEARS,
  BONUS_NAME_MAX,
  BONUS_PARTS_MAX,
  bonusPartSchema,
  BONUSES_MAX,
  mergeParts,
  nextBonusMonth,
  placeKey,
} from "@/lib/finance/bonuses";
import { sumCents } from "@/lib/money";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

/**
 * Bonuses in Planning. Each belongs to the person who planned it: another member's is "unknown" here,
 * whatever the role. They only feed that person's own view of the debt planner and the goals.
 */

function done() {
  revalidatePath("/planning");
  revalidatePath("/planning/goals");
  revalidatePath("/planning/bonuses");
}

async function ownBonus(auth: AuthContext, id: string) {
  const row = await db.query.plannedBonuses.findFirst({ where: and(eq(plannedBonuses.id, z.uuid().parse(id)), ownBonuses(auth)) });
  if (!row) throw new AuthorizationError("Unknown bonus.");
  return row;
}

const thisMonthOf = async (auth: AuthContext) => {
  const household = await getHousehold(auth.user.householdId);
  return { currency: household.baseCurrency, thisMonth: todayISO(household.timezone).slice(0, 7) };
};

const bonusSchema = z.object({
  name: z.string().max(500),
  month: z.string().refine((v) => isISOMonth(v), "Pick a month"),
  yearly: z.boolean(),
  amountCents: z.number().int().min(1).max(BONUS_AMOUNT_MAX),
  parts: z.array(bonusPartSchema).max(BONUS_PARTS_MAX),
});

export type BonusInput = z.input<typeof bonusSchema>;

/** Plan a bonus, or change one (`id`). */
export async function saveBonusAction(input: { id?: string | null; bonus: BonusInput }, saveId?: string) {
  return runSave(input?.id ? undefined : saveId, input, async () => {
    const auth = await requireSession();
    const d = bonusSchema.parse(input.bonus);
    const existing = input.id ? await ownBonus(auth, input.id) : null;
    const { currency, thisMonth } = await thisMonthOf(auth);

    const name = d.name.replace(/\s+/g, " ").trim();
    if (!name) throw new UserFacingError("Give it a name.");
    if (name.length > BONUS_NAME_MAX) throw new UserFacingError(`Keep the name under ${BONUS_NAME_MAX} characters.`);
    if (d.month < thisMonth) throw new UserFacingError("Pick this month or a later one.");
    if (d.month > addMonths(thisMonth, BONUS_MAX_YEARS * 12)) throw new UserFacingError(`Pick a month within the next ${BONUS_MAX_YEARS} years.`);

    const parts = mergeParts(d.parts);
    const places = new Set((await bonusPlaces(auth, currency, thisMonth)).map(placeKey));
    if (parts.some((p) => !places.has(placeKey(p)))) throw new UserFacingError("One of the places it goes isn't here any more. Pick another.");
    if (sumCents(parts.map((p) => p.cents)) > d.amountCents) throw new UserFacingError("The parts add up to more than the bonus.");

    const values = { name, month: monthStart(d.month), yearly: d.yearly, amountCents: d.amountCents, parts };
    if (existing) {
      await db
        .update(plannedBonuses)
        .set({ ...values, updatedAt: new Date() })
        .where(and(eq(plannedBonuses.id, existing.id), ownBonuses(auth)));
      done();
      return { id: existing.id };
    }
    const [{ n }] = await db.select({ n: count() }).from(plannedBonuses).where(ownBonuses(auth));
    if (n >= BONUSES_MAX) throw new UserFacingError(`That's ${BONUSES_MAX} bonuses planned already. Remove one first.`);
    const [row] = await db
      .insert(plannedBonuses)
      .values({ householdId: auth.user.householdId, ownerUserId: auth.user.id, ...values })
      .returning({ id: plannedBonuses.id });
    done();
    return { id: row.id };
  });
}

/**
 * The bonus came and went where it should: a yearly one moves on to next year, a one-time one is
 * removed. So money already in a balance isn't counted a second time.
 */
export async function bonusUsedAction(input: { id: string }, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const row = await ownBonus(auth, input.id);
    const { thisMonth } = await thisMonthOf(auth);
    const mine = and(eq(plannedBonuses.id, row.id), ownBonuses(auth));
    let next: string | null = null;
    if (row.yearly) {
      next = addMonths(nextBonusMonth({ month: row.month.slice(0, 7), yearly: true }, thisMonth)!, 12);
      await db.update(plannedBonuses).set({ month: monthStart(next), updatedAt: new Date() }).where(mine);
    } else await db.delete(plannedBonuses).where(mine);
    done();
    return { next };
  });
}

export async function deleteBonusAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const row = await ownBonus(auth, input.id);
    await db.delete(plannedBonuses).where(and(eq(plannedBonuses.id, row.id), ownBonuses(auth)));
    done();
    return null;
  });
}
