import type { Metadata } from "next";
import { RulesView } from "@/components/rules/rules-view";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { getRulesPageData } from "@/lib/data/rules";

export const metadata: Metadata = { title: "Rules & Learning" };

export default async function RulesPage() {
  const auth = await requireSession();
  const [data, household] = await Promise.all([getRulesPageData(auth), getHousehold(auth.user.householdId)]);
  return <RulesView data={data} currency={household.baseCurrency} />;
}
