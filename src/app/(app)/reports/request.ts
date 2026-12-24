import "server-only";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { todayISO } from "@/lib/dates";
import { FLOW_PERIODS, parseFlowView, parseReportPeriod } from "@/lib/finance/reports";

export type ReportSearchParams = Promise<Record<string, string | string[] | undefined>>;

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/** The signed-in viewer, their scope and month, and the report's own URL choices. */
export async function reportRequest(searchParams: ReportSearchParams) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const sp = await searchParams;
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  return {
    auth,
    scope,
    month,
    today: todayISO(household.timezone),
    currency: household.baseCurrency,
    period: parseReportPeriod(one(sp.period)),
    /** Reports → Flow's choice: one month by default. */
    flowPeriod: parseReportPeriod(one(sp.period), FLOW_PERIODS, "month"),
    view: parseFlowView(one(sp.view)),
    merchant: one(sp.merchant)?.slice(0, 200) || null,
  };
}
