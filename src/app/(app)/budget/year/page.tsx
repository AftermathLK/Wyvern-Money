import type { Metadata } from "next";
import Link from "next/link";
import { BudgetNav } from "@/components/budget/budget-nav";
import { BudgetYearFilters } from "@/components/budget/budget-year-filters";
import { BudgetYearTable } from "@/components/budget/budget-year-table";
import { parseYearShow } from "@/components/budget/year-show";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { PageHeader } from "@/components/common/page-header";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { getBudgetYear } from "@/lib/data/budget";
import { formatMonthLabel, todayISO } from "@/lib/dates";
import { SCOPE_LABELS } from "@/lib/scope";

export const metadata: Metadata = { title: "Year · Budget" };

export default async function BudgetYearPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const [scope, month, sp] = await Promise.all([getScope(), getSelectedMonth(household.timezone), searchParams]);
  const show = parseYearShow(sp.show);
  const year = await getBudgetYear(auth, scope, month);
  const today = todayISO(household.timezone);
  const empty = year.groups.length === 0;

  return (
    <>
      <PageHeader title="Budget" description={`${SCOPE_LABELS[scope]} · ${year.year}`} className="mb-4" />
      <BudgetNav />
      <OtherCurrencyNote />
      <BudgetYearFilters show={show} summary={`Year to date through ${formatMonthLabel(month)} (the month picker)`} />
      {empty ? (
        <p className="rounded-xl border border-dashed border-hairline px-4 py-10 text-center text-sm text-muted-foreground">
          No budget categories in this view yet. Set targets on the{" "}
          <Link href="/budget" className="underline underline-offset-4">
            Budget
          </Link>{" "}
          page.
        </p>
      ) : (
        <>
          <BudgetYearTable year={year} show={show} currency={household.baseCurrency} currentMonth={today.slice(0, 7)} />
          <p className="mt-3 text-xs text-muted-foreground">
            {show === "diff"
              ? "Difference = budgeted − spent, or received − budgeted for income: above zero is better. "
              : "Each month is what the Budget page shows for it. "}
            A rollover envelope&apos;s carried-in money isn&apos;t counted here; its Available on the Budget page has it. Amounts are
            rounded to whole amounts; the CSV has cents.
          </p>
        </>
      )}
    </>
  );
}
