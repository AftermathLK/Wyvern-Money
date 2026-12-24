import type { Metadata } from "next";
import { DebtPlanner } from "@/components/planning/debt-planner";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { listBonuses } from "@/lib/data/bonuses";
import { getDebtPlannerData } from "@/lib/data/debt";
import { todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Planning" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** An amount typed into the address: kept as text (the planner reads it), at most 20 characters. */
const text = (v: string | string[] | undefined) => (first(v) ?? "").slice(0, 20);

export default async function PlanningPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const params = await searchParams;
  const [data, bonuses] = await Promise.all([getDebtPlannerData(auth, scope, todayISO(household.timezone)), listBonuses(auth)]);

  return (
    <DebtPlanner
      key={scope}
      data={data}
      bonuses={bonuses}
      scope={scope}
      currency={household.baseCurrency}
      initial={{
        strategy: first(params.strategy) === "snowball" ? "snowball" : "avalanche",
        extra: text(params.extra),
        lump: text(params.lump),
        mortgages: first(params.mortgages) === "1",
        debt: first(params.debt) ?? null,
        debtExtra: text(params.debtExtra),
        bonuses: first(params.bonuses) !== "0",
      }}
    />
  );
}
