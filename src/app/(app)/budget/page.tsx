import type { Metadata } from "next";
import { BudgetView } from "@/components/budget/budget-view";
import { SplitSummaryCard } from "@/components/budget/split-summary-card";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { getBudgetMonth, getHouseholdSplitSummary } from "@/lib/data/budget";
import { formatMonthLabel, todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Budget" };

export default async function BudgetPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  const today = todayISO(household.timezone);
  const [data, split] = await Promise.all([
    getBudgetMonth(auth, scope, month, today),
    scope === "personal" ? Promise.resolve(null) : getHouseholdSplitSummary(auth, month, household.defaultSplit),
  ]);
  const monthLabel = formatMonthLabel(month);

  return (
    <BudgetView
      key={`${scope}|${month}`}
      data={data}
      currency={household.baseCurrency}
      monthLabel={monthLabel}
      note={<OtherCurrencyNote />}
      aside={split && <SplitSummaryCard data={split} currency={household.baseCurrency} monthLabel={monthLabel} />}
    />
  );
}
