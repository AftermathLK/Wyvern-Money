import type { Metadata } from "next";
import Link from "next/link";
import { Money } from "@/components/common/money";
import { FlowList, MoneyFlowChart } from "@/components/reports/money-flow-chart";
import { ReportFilters } from "@/components/reports/report-filters";
import { rangeLabel } from "@/components/reports/report-text";
import { SpendingTreemap, TreemapLegend } from "@/components/reports/spending-treemap";
import { EmptyReport, HistoryNote, StatTile } from "@/components/reports/stat-tile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getFlowReport } from "@/lib/data/report-pages";
import { formatMonthLabel } from "@/lib/dates";
import { FLOW_PERIODS } from "@/lib/finance/reports";
import { formatCents, sumCents } from "@/lib/money";
import { SCOPE_LABELS } from "@/lib/scope";
import { reportRequest, type ReportSearchParams } from "../request";

export const metadata: Metadata = { title: "Flow · Reports" };

export default async function FlowReportPage({ searchParams }: { searchParams: ReportSearchParams }) {
  const r = await reportRequest(searchParams);
  const { range, flow, spending, accountCount } = await getFlowReport(r.auth, r.scope, { ...r, period: r.flowPeriod });
  const hasData = flow.total > 0;
  const money = (c: number) => formatCents(c, { currency: r.currency, hideCents: true });
  const refunds = spending.groups.flatMap((g) => g.rows.filter((row) => row.total < 0).map((row) => ({ ...row, group: g.label })));
  const shown = sumCents(spending.groups.flatMap((g) => g.rows.filter((row) => row.total > 0).map((row) => row.total)));
  const fromSavings = flow.sources.find((n) => n.role === "fromSavings");
  const fromBalances = flow.sources.find((n) => n.role === "fromBalances");

  return (
    <>
      <ReportFilters
        period={r.flowPeriod}
        periods={FLOW_PERIODS}
        defaultPeriod="month"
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
            <StatTile label="Income">
              <Money cents={flow.incomeCents} currency={r.currency} hideCents className="text-inflow" />
            </StatTile>
            <StatTile label="Spending">
              <Money cents={flow.expenseCents} currency={r.currency} hideCents className="text-outflow" />
            </StatTile>
            <StatTile label={flow.savingsCents < 0 ? "Taken from savings" : "Set aside"}>
              <Money cents={Math.abs(flow.savingsCents)} currency={r.currency} hideCents />
            </StatTile>
            <StatTile label="Net" sub="income − spending">
              <Money cents={flow.netCents} currency={r.currency} hideCents tone="flow" />
            </StatTile>
          </div>

          <Card className="gap-4">
            <CardHeader>
              <CardTitle>Where the money went</CardTitle>
              <CardDescription>
                {fromBalances
                  ? `More went out than came in: ${fromSavings ? `${money(fromSavings.cents)} came out of savings categories and ` : ""}${money(fromBalances.cents)} out of account balances.`
                  : fromSavings
                    ? `${money(fromSavings.cents)} came back out of savings categories.`
                    : "Income on the left, through to bills, everyday spending, savings and what was left over."}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
              <MoneyFlowChart flow={flow} currency={r.currency} />
              <div className="grid gap-5 sm:grid-cols-2">
                <FlowList title="Came from" nodes={flow.sources} total={flow.total} currency={r.currency} />
                <FlowList title="Went to" nodes={flow.targets} total={flow.total} currency={r.currency} />
              </div>
              <p className="text-xs text-muted-foreground">
                The same figures as Cash flow. Refunds that came to more than a kind&apos;s spending count as money in;
                &ldquo;Set aside&rdquo; is money budgeted to savings categories, which stays yours.
              </p>
            </CardContent>
          </Card>

          <Card className="gap-4">
            <CardHeader>
              <CardTitle>Spending by category</CardTitle>
              <CardDescription>
                Each tile&apos;s size is what it spent; click one to list its transactions. Totals {money(spending.total)}, the same as{" "}
                <Link href={r.flowPeriod === "month" ? "/reports/categories" : `/reports/categories?period=${r.flowPeriod}`} className="underline underline-offset-4">
                  Categories
                </Link>
                .
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5 @container lg:grid-cols-[minmax(0,1fr)_18rem]">
              {shown > 0 ? (
                <SpendingTreemap groups={spending.groups} currency={r.currency} shown={shown} />
              ) : (
                <EmptyReport>Nothing was spent in this period.</EmptyReport>
              )}
              <div className="grid content-start gap-4">
                <TreemapLegend groups={spending.groups} currency={r.currency} shown={shown} />
                {refunds.length > 0 && (
                  <div className="text-xs text-muted-foreground">
                    <div className="mb-1 font-medium">More came back than went out</div>
                    <ul className="grid gap-0.5">
                      {refunds.map((row) => (
                        <li key={row.key} className="flex gap-2">
                          <span className="min-w-0 flex-1 truncate">{row.label}</span>
                          <span className="num">{money(row.total)}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1">These come off the total, so the tiles add to {money(shown)}.</p>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
