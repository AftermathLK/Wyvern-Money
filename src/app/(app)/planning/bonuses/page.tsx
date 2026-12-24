import type { Metadata } from "next";
import { BonusesView } from "@/components/planning/bonuses-view";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { getBonusesPageData } from "@/lib/data/bonuses";
import { todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Bonuses" };

export default async function BonusesPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const data = await getBonusesPageData(auth, household.baseCurrency, todayISO(household.timezone).slice(0, 7));
  return <BonusesView data={data} currency={household.baseCurrency} />;
}
