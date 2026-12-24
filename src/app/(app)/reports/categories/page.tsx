import type { Metadata } from "next";
import { CategoryReport } from "@/components/reports/category-report";
import { ReportFilters } from "@/components/reports/report-filters";
import { exportHref, rangeLabel } from "@/components/reports/report-text";
import { EmptyReport, HistoryNote } from "@/components/reports/stat-tile";
import { getCategoryReport } from "@/lib/data/report-pages";
import { formatMonthLabel } from "@/lib/dates";
import { FLOW_VIEWS, VIEW_LABELS } from "@/lib/finance/reports";
import { SCOPE_LABELS } from "@/lib/scope";
import { reportRequest, type ReportSearchParams } from "../request";

export const metadata: Metadata = { title: "Categories · Reports" };

export default async function CategoryReportPage({ searchParams }: { searchParams: ReportSearchParams }) {
  const r = await reportRequest(searchParams);
  const { range, matrix } = await getCategoryReport(r.auth, r.scope, r);
  const empty = matrix.groups.length === 0;
  return (
    <>
      <ReportFilters
        period={r.period}
        view={r.view}
        views={FLOW_VIEWS}
        exportHref={empty ? undefined : exportHref("categories", { period: r.period, view: r.view })}
        summary={`${SCOPE_LABELS[r.scope]} · ${rangeLabel(range)}`}
      />
      <HistoryNote historyStart={range.historyStart} label={range.historyStart ? formatMonthLabel(range.historyStart) : ""} />
      {empty ? (
        <EmptyReport>No {VIEW_LABELS[r.view].toLowerCase()} in this period.</EmptyReport>
      ) : (
        // Keyed so a new period or view starts from its own biggest row.
        <CategoryReport
          key={`${r.view}|${range.from}|${range.to}|${r.scope}`}
          matrix={matrix}
          currency={r.currency}
          partialMonth={range.partialMonth}
        />
      )}
    </>
  );
}
