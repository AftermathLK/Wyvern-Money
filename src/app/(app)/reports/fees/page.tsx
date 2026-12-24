import type { Metadata } from "next";
import { Home } from "lucide-react";
import { Money } from "@/components/common/money";
import { FeeRowMenu } from "@/components/reports/fee-kind-menu";
import { MonthBars } from "@/components/reports/report-charts";
import { ReportFilters } from "@/components/reports/report-filters";
import { VIEW_COLOR, exportHref, rangeLabel } from "@/components/reports/report-text";
import { EmptyReport, HistoryNote, StatTile } from "@/components/reports/stat-tile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FEE_LIST_LIMIT, getFeeReport } from "@/lib/data/report-pages";
import { dayLabel, formatMonthLabel } from "@/lib/dates";
import { FEE_KIND_LABELS } from "@/lib/finance/fees";
import { divideCents, formatBps, percentBps } from "@/lib/money";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { reportRequest, type ReportSearchParams } from "../request";

export const metadata: Metadata = { title: "Fees · Reports" };

export default async function FeesReportPage({ searchParams }: { searchParams: ReportSearchParams }) {
  const r = await reportRequest(searchParams);
  const { range, summary: s, items, accountNames, accountCount } = await getFeeReport(r.auth, r.scope, r);
  const shown = items.slice(0, FEE_LIST_LIMIT);
  const partialAt = range.partialMonth ? range.months.indexOf(range.partialMonth) : -1;
  const fullTotal = s.totalCents - (partialAt >= 0 ? s.byMonth[partialAt] : 0);
  const perMonth = range.fullMonths > 0 ? divideCents(fullTotal, range.fullMonths) : null;
  const charges = s.byKind.reduce((n, k) => n + k.charges, 0);
  const reversals = s.byKind.reduce((n, k) => n + k.reversals, 0);
  const data = range.months.map((month, i) => ({ month, cents: s.byMonth[i], partial: month === range.partialMonth }));

  return (
    <>
      <ReportFilters
        period={r.period}
        exportHref={items.length ? exportHref("fees", { period: r.period }) : undefined}
        summary={`${SCOPE_LABELS[r.scope]} · ${rangeLabel(range)}`}
      />
      <HistoryNote historyStart={range.historyStart} label={range.historyStart ? formatMonthLabel(range.historyStart) : ""} />
      {items.length === 0 ? (
        <EmptyReport>{accountCount ? "No fees or interest charges in this period." : "No accounts in this view yet."}</EmptyReport>
      ) : (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Fees and interest" sub={reversals ? `after ${reversals} given back` : undefined}>
              <Money cents={s.totalCents} currency={r.currency} />
            </StatTile>
            <StatTile label="Per month" sub={range.partialMonth ? "full months" : undefined}>
              {perMonth === null ? "—" : <Money cents={perMonth} currency={r.currency} />}
            </StatTile>
            <StatTile label="Charges">
              <span className="num">{charges}</span>
            </StatTile>
            <StatTile label="Home loan interest" sub={s.homeLoan.count ? "kept apart, not in the total" : "none in this period"}>
              <Money cents={s.homeLoan.costCents} currency={r.currency} />
            </StatTile>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Card className="gap-4 xl:col-span-2">
              <CardHeader>
                <CardTitle>By month</CardTitle>
                <CardDescription>Fees and interest, home loan interest left out, what came back taken off</CardDescription>
              </CardHeader>
              <CardContent>
                <MonthBars data={data} color={VIEW_COLOR.spending} currency={r.currency} label="Fees and interest by month" seriesLabel="Fees and interest" />
              </CardContent>
            </Card>
            <Card className="gap-3">
              <CardHeader>
                <CardTitle>By kind</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-5">
                {s.byKind.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Only home loan interest in this period.</p>
                ) : (
                  <ul className="grid gap-2 text-sm">
                    {s.byKind.map((k) => (
                      <li key={k.kind} className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block truncate">{FEE_KIND_LABELS[k.kind]}</span>
                          <span className="block text-xs text-muted-foreground">
                            {k.charges} charge{k.charges === 1 ? "" : "s"}
                            {k.reversals ? `, ${k.reversals} given back` : ""}
                            {k.last ? ` · last ${dayLabel(k.last, true)}` : ""}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-baseline gap-2">
                          <Money cents={k.costCents} currency={r.currency} />
                          <span className="num w-10 text-right text-xs text-muted-foreground">
                            {s.totalCents > 0 && k.costCents > 0 ? formatBps(percentBps(k.costCents, s.totalCents), { digits: 0 }) : ""}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {s.byAccount.length > 1 && (
                  <div className="grid gap-2 border-t border-hairline pt-4 text-sm">
                    <div className="text-xs font-medium text-muted-foreground">By account</div>
                    <ul className="grid gap-1.5">
                      {s.byAccount.map((a) => (
                        <li key={a.accountId} className="flex items-baseline justify-between gap-3">
                          <span className="truncate">{accountNames[a.accountId] ?? "Account"}</span>
                          <Money cents={a.costCents} currency={r.currency} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
            <div className="px-4 py-3">
              <h2 className="text-base font-semibold">Fee and interest charges</h2>
              <p className="text-xs text-muted-foreground">
                Found by their wording or the bank&apos;s own category. Not a fee, or a kind that&apos;s wrong? Change it with the row&apos;s menu.
                {items.length > shown.length && ` The latest ${shown.length} of ${items.length}; the CSV has them all.`}
              </p>
            </div>
            <Table className="table-fixed">
              <colgroup>
                <col className="hidden w-28 @xl:table-column" />
                <col />
                <col className="hidden @2xl:table-column" />
                <col className="hidden @xl:table-column" />
                <col className="w-28" />
                <col className="w-10" />
              </colgroup>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="hidden pl-4 text-xs @xl:table-cell">Date</TableHead>
                  <TableHead className="pl-4 text-xs @xl:pl-2">Payee</TableHead>
                  <TableHead className={cn("text-xs", "hidden @2xl:table-cell")}>Account</TableHead>
                  <TableHead className={cn("text-xs", "hidden @xl:table-cell")}>Kind</TableHead>
                  <TableHead className="text-right text-xs">Amount</TableHead>
                  <TableHead className="pr-2">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((it) => {
                  const kind = (
                    <span className="inline-flex items-center gap-1">
                      {it.homeLoan && <Home className="size-3 shrink-0 text-muted-foreground" aria-label="Home loan:" />}
                      {FEE_KIND_LABELS[it.kind]}
                      {it.reversal ? " · given back" : ""}
                    </span>
                  );
                  return (
                    <TableRow key={it.transactionId}>
                      <TableCell className="num hidden pl-4 text-muted-foreground @xl:table-cell">{dayLabel(it.date, true)}</TableCell>
                      <TableCell className="pl-4 @xl:pl-2">
                        <div className="line-clamp-2 break-words whitespace-normal @xl:line-clamp-1" title={it.payee}>
                          {it.payee}
                        </div>
                        <div className="truncate text-xs text-muted-foreground @2xl:hidden">
                          <span className="hidden @xl:inline">{it.accountName}</span>
                          <span className="@xl:hidden">
                            <span className="num">{dayLabel(it.date, true)}</span> · {it.homeLoan ? "Home loan " : ""}
                            {it.homeLoan ? FEE_KIND_LABELS[it.kind].toLowerCase() : FEE_KIND_LABELS[it.kind]}
                            {it.reversal ? ", given back" : ""} · {it.accountName}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden truncate text-muted-foreground @2xl:table-cell">{it.accountName}</TableCell>
                      <TableCell className="hidden truncate @xl:table-cell">{kind}</TableCell>
                      <TableCell className="text-right">
                        <Money cents={it.amountCents} currency={r.currency} tone="flow" />
                      </TableCell>
                      <TableCell className="pr-2 text-right">
                        {it.editable && <FeeRowMenu transactionId={it.transactionId} value={it.by === "tag" ? it.kind : "auto"} />}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </>
  );
}
