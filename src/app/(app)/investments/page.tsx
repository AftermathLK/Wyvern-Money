import type { Metadata } from "next";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { InvestmentsView } from "@/components/investments/investments-view";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { getInvestmentsPageData } from "@/lib/data/investments";
import { getPerformanceData } from "@/lib/data/performance";
import { getTargetMix } from "@/lib/data/target-mix";
import { todayISO } from "@/lib/dates";
import { parseBenchmark } from "@/lib/finance/benchmarks";
import { parsePerformancePeriod } from "@/lib/finance/performance";

export const metadata: Metadata = { title: "Investments" };

export default async function InvestmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const params = await searchParams;
  const period = parsePerformancePeriod(params.period);
  const benchmark = parseBenchmark(params.vs);
  const today = todayISO(household.timezone);
  const [data, performance, target] = await Promise.all([
    getInvestmentsPageData(auth, scope, today),
    getPerformanceData(auth, scope, period, today, benchmark),
    getTargetMix(auth, scope),
  ]);
  return (
    <InvestmentsView
      key={scope}
      data={data}
      performance={performance}
      target={target}
      currency={household.baseCurrency}
      today={today}
      note={<OtherCurrencyNote only={["investment", "retirement"]} />}
    />
  );
}
