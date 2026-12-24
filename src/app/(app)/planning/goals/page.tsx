import type { Metadata } from "next";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { GoalsView } from "@/components/planning/goals-view";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { listBonuses } from "@/lib/data/bonuses";
import { getGoalsPageData } from "@/lib/data/goals";
import { todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Goals" };

export default async function GoalsPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const data = await getGoalsPageData(auth, scope, todayISO(household.timezone), await listBonuses(auth));
  return <GoalsView key={scope} data={data} scope={scope} currency={household.baseCurrency} note={<OtherCurrencyNote />} />;
}
