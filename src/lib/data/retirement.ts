import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import type { ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { retirementPlans } from "@/lib/db/schema";
import { contributionPlan } from "@/lib/finance/contribution-plan";
import { retirementAccountsOf, withDefaults, type RetirementPlan } from "@/lib/finance/retirement";
import type { Cents } from "@/lib/money";
import { getContributionSettings } from "./contributions";
import { loadPayStubs } from "./pay-history";
import { getCashFlowReport } from "./report-pages";

/**
 * Planning → Retirement. A person's scenarios are theirs alone, whatever their role; the accounts a plan starts from
 * are the ones they can see. Projections are worked out in the browser from what this returns.
 */

/** A person's retirement plans are theirs alone: another member's is never read. */
export const ownRetirementPlans = (auth: AuthContext) =>
  and(eq(retirementPlans.ownerUserId, auth.user.id), eq(retirementPlans.householdId, auth.user.householdId))!;

export interface RetirementAccount {
  id: string;
  name: string;
  institution: string | null;
  mask: string | null;
  accountClass: string;
  balanceCents: Cents;
}

export interface SavedRetirementPlan {
  id: string;
  name: string;
  plan: RetirementPlan;
}

export interface RetirementPageData {
  thisYear: number;
  accounts: RetirementAccount[];
  plans: SavedRetirementPlan[];
  /** From the caller's 401(k) & HSA settings. */
  birthYear: number | null;
  /** The last full year's 401(k) and HSA money off the caller's own paystubs (theirs and the employer's HSA). */
  fromPaystubs: { year: number; retirementCents: Cents; hsaCents: Cents } | null;
  /** Spending a year in what the caller sees: the average full month of the last 12 × 12. */
  spendingCents: Cents | null;
}

export async function listRetirementPlans(auth: AuthContext): Promise<SavedRetirementPlan[]> {
  const rows = await db.select().from(retirementPlans).where(ownRetirementPlans(auth)).orderBy(asc(retirementPlans.createdAt), asc(retirementPlans.id));
  return rows.map((r) => ({ id: r.id, name: r.name, plan: withDefaults(r.plan) }));
}

export async function getRetirementPageData(auth: AuthContext, currency: string, today: ISODate): Promise<RetirementPageData> {
  const [accounts, plans, settings, stubs, cashFlow] = await Promise.all([
    listAccessibleAccounts(auth, "all"),
    listRetirementPlans(auth),
    getContributionSettings(auth),
    loadPayStubs(auth),
    getCashFlowReport(auth, "all", { period: "12m", month: today.slice(0, 7), today }),
  ]);
  const pay = contributionPlan(stubs, settings, today);
  const last = pay?.past[0];
  const average = cashFlow.report.average;
  return {
    thisYear: Number(today.slice(0, 4)),
    accounts: retirementAccountsOf(accounts, currency).map((a) => ({
      id: a.id,
      name: a.customName || a.name,
      institution: a.institutionName,
      mask: a.mask,
      accountClass: a.accountClass,
      balanceCents: a.currentBalanceCents,
    })),
    plans,
    birthYear: settings.birthYear,
    fromPaystubs:
      last && last.retirement + last.hsaOwn + last.hsaEmployer > 0
        ? { year: last.year, retirementCents: last.retirement, hsaCents: last.hsaOwn + last.hsaEmployer }
        : null,
    spendingCents: average && average.expenseCents > 0 ? average.expenseCents * 12 : null,
  };
}

/** The caller's own scenarios for "Export my data": accounts only those the export lists. */
export async function retirementPlansForExport(auth: AuthContext, exportedAccountIds: ReadonlySet<string>) {
  return (await listRetirementPlans(auth)).map(({ name, plan }) => ({
    name,
    plan: { ...plan, accountIds: plan.accountIds.filter((id) => exportedAccountIds.has(id)) },
  }));
}
