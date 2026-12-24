import type { Metadata } from "next";
import { Money } from "@/components/common/money";
import { CashFlowCharts } from "@/components/reports/report-charts";
import { CashFlowTable } from "@/components/reports/cash-flow-table";
import { ReportFilters } from "@/components/reports/report-filters";
import { exportHref, rangeLabel } from "@/components/reports/report-text";
import { EmptyReport, HistoryNote, StatTile } from "@/components/reports/stat-tile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCashFlowReport } from "@/lib/data/report-pages";
import { formatMonthLabel } from "@/lib/dates";
import { formatBps, formatCents } from "@/lib/money";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { reportRequest, type ReportSearchParams } from "./request";

export const metadata: Metadata = { title: "Cash flow · Reports" };

export default async function CashFlowReportPage({ searchParams }: { searchParams: ReportSearchParams }) {
  const r = await reportRequest(searchParams);
  const { range, report, accountCount } = await getCashFlowReport(r.auth, r.scope, r);
  const { total, average } = report;
  const hasData = report.rows.some((m) => m.incomeCents || m.expenseCents || m.savingsCents);
  const perMonth = (cents: number | undefined) =>
    cents === undefined ? undefined : `${formatCents(cents, { currency: r.currency, hideCents: true })} a month`;

  return (
    <>
      <ReportFilters
        period={r.period}
        exportHref={hasData ? exportHref("cash-flow", { period: r.period }) : undefined}
        summary={`${SCOPE_LABELS[r.scope]} · ${rangeLabel(range)}`}
      />
      <HistoryNote historyStart={range.historyStart} label={range.historyStart ? formatMonthLabel(range.historyStart) : ""} />

      {!hasData ? (
        <EmptyReport>
          {accountCount ? "No income or spending in this period." : "No accounts in this view yet: link or add one to see reports."}
        </EmptyReport>
      ) : (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Income" sub={perMonth(average?.incomeCents)}>
              <Money cents={total.incomeCents} currency={r.currency} hideCents className="text-inflow" />
            </StatTile>
            <StatTile label="Spending" sub={perMonth(average?.expenseCents)}>
              <Money cents={total.expenseCents} currency={r.currency} hideCents className="text-outflow" />
            </StatTile>
            <StatTile
              label="Net"
              sub={
                total.savingsCents
                  ? `${formatCents(total.savingsCents, { currency: r.currency, hideCents: true })} of it set aside`
                  : perMonth(average?.netCents)
              }
            >
              <Money cents={total.netCents} currency={r.currency} hideCents tone="flow" />
            </StatTile>
            <StatTile
              label="Savings rate"
              sub={
                average && range.partialMonth && average.savingsRateBps !== null
                  ? `${formatBps(average.savingsRateBps)} over full months`
                  : "of income kept"
              }
            >
              <span className={cn("num", total.savingsRateBps !== null && total.savingsRateBps < 0 && "text-outflow")}>
                {total.savingsRateBps === null ? "—" : formatBps(total.savingsRateBps)}
              </span>
            </StatTile>
          </div>

          <Card className="gap-4">
            <CardHeader>
              <CardTitle>Income vs spending</CardTitle>
              <CardDescription>By month. Money set aside to savings categories counts as kept, not spent.</CardDescription>
            </CardHeader>
            <CardContent>
              <CashFlowCharts rows={report.rows} currency={r.currency} />
            </CardContent>
          </Card>

          <CashFlowTable report={report} currency={r.currency} />
        </div>
      )}
    </>
  );
}
