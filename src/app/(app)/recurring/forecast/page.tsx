import type { Metadata } from "next";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { ForecastView } from "@/components/recurring/forecast-view";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { getForecast } from "@/lib/data/forecast";
import { todayISO } from "@/lib/dates";
import { parseHorizon } from "@/lib/finance/forecast";
import { loadPrefs } from "@/lib/notify/engine";

export const metadata: Metadata = { title: "Forecast" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ForecastPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const params = await searchParams;
  const days = parseHorizon(first(params.days));
  const everyday = first(params.everyday) !== "0";
  const deposits = first(params.deposits) !== "0";
  // Expected refunds count only when asked for: a store may never send one.
  const refunds = first(params.refunds) === "1";
  const today = todayISO(household.timezone);
  const prefs = (await loadPrefs([auth.user.id])).get(auth.user.id)!;
  const data = await getForecast(auth, scope, today, days, { everyday, deposits, refunds, thresholdCents: prefs.lowBalanceThresholdCents });

  // The account asked for (an alert's link), else the one closest to (or furthest below) the line.
  const asked = first(params.account);
  const tightest = [...data.accounts].sort((a, b) => a.projection.lowCents - b.projection.lowCents)[0];
  const initial = data.accounts.find((a) => a.id === asked)?.id ?? tightest?.id ?? null;

  return (
    <ForecastView
      key={scope}
      data={data}
      scope={scope}
      currency={household.baseCurrency}
      initialAccountId={initial}
      note={<OtherCurrencyNote only={["checking", "savings", "cash"]} />}
      alerts={{ on: prefs.notifyLowBalance, days: prefs.lowBalanceDays }}
    />
  );
}
