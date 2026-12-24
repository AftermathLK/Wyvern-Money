import type { Metadata } from "next";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { RecurringView } from "@/components/recurring/recurring-view";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { getForecast } from "@/lib/data/forecast";
import { getRecurringPageData } from "@/lib/data/recurring";
import { todayISO } from "@/lib/dates";
import { loadPrefs } from "@/lib/notify/engine";

export const metadata: Metadata = { title: "Recurring" };

const FORECAST_DAYS = 30;

export default async function RecurringPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  const today = todayISO(household.timezone);
  const prefs = (await loadPrefs([auth.user.id])).get(auth.user.id)!;
  const [data, forecast] = await Promise.all([
    getRecurringPageData(auth, scope, month, today),
    getForecast(auth, scope, today, FORECAST_DAYS, { thresholdCents: prefs.lowBalanceThresholdCents }),
  ]);
  return <RecurringView key={`${scope}|${month}`} data={data} forecast={forecast} currency={household.baseCurrency} note={<OtherCurrencyNote />} />;
}
