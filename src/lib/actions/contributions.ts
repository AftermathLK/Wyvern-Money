"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { contributionSettings } from "@/lib/db/schema";
import { runAction, UserFacingError } from "./result";

const settingsSchema = z.object({
  birthYear: z.number().int().nullable(),
  hsaCoverage: z.enum(["self", "family"]).nullable(),
});

/** The caller's own birth year and HSA coverage, which decide their yearly limits. */
export async function saveContributionSettingsAction(input: z.input<typeof settingsSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = settingsSchema.parse(input);
    const year = Number(todayISO((await getHousehold(auth.user.householdId)).timezone).slice(0, 4));
    if (d.birthYear !== null && (d.birthYear < year - 110 || d.birthYear > year - 14)) throw new UserFacingError("Type the year you were born, like 1985.");
    const values = { ...d, householdId: auth.user.householdId };
    await db
      .insert(contributionSettings)
      .values({ userId: auth.user.id, ...values })
      .onConflictDoUpdate({ target: contributionSettings.userId, set: { ...values, updatedAt: new Date() } });
    revalidatePath("/taxes/contributions");
    return null;
  });
}
