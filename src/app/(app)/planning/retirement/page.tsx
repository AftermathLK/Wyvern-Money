import type { Metadata } from "next";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { RetirementView } from "@/components/planning/retirement-view";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { getRetirementPageData } from "@/lib/data/retirement";
import { todayISO } from "@/lib/dates";
import { RETIREMENT_ACCOUNT_CLASSES } from "@/lib/finance/retirement";

export const metadata: Metadata = { title: "Retirement" };

export default async function RetirementPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const data = await getRetirementPageData(auth, household.baseCurrency, todayISO(household.timezone));
  return <RetirementView data={data} currency={household.baseCurrency} note={<OtherCurrencyNote only={RETIREMENT_ACCOUNT_CLASSES} scope="all" />} />;
}
