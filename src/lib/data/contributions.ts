import "server-only";
import { and, eq } from "drizzle-orm";
import type { AuthContext } from "@/lib/auth/access";
import type { ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { contributionSettings } from "@/lib/db/schema";
import { contributionPlan } from "@/lib/finance/contribution-plan";
import { NO_SETTINGS, type ContributionPlan, type ContributionSettings } from "@/lib/finance/contributions";
import { loadPayStubs } from "./pay-history";

/** The caller's own limits settings; nobody else's are ever read. */
export async function getContributionSettings(auth: AuthContext): Promise<ContributionSettings> {
  const [row] = await db
    .select({ birthYear: contributionSettings.birthYear, hsaCoverage: contributionSettings.hsaCoverage })
    .from(contributionSettings)
    .where(and(eq(contributionSettings.userId, auth.user.id), eq(contributionSettings.householdId, auth.user.householdId)));
  return row ?? NO_SETTINGS;
}

export interface ContributionsPageData {
  settings: ContributionSettings;
  /** Null when none of the caller's paystubs shows a 401(k) or an HSA. */
  plan: ContributionPlan | null;
}

/** The caller's own 401(k) and HSA, off their own paystubs. */
export async function getContributionsPageData(auth: AuthContext, today: ISODate): Promise<ContributionsPageData> {
  const [settings, stubs] = await Promise.all([getContributionSettings(auth), loadPayStubs(auth)]);
  return { settings, plan: contributionPlan(stubs, settings, today) };
}
