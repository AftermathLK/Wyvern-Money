import type { Metadata } from "next";
import { ArrowLeft, ExternalLink, Lock } from "lucide-react";
import Link from "next/link";
import { Money } from "@/components/common/money";
import { MerchantList } from "@/components/reports/merchant-list";
import { MonthBars } from "@/components/reports/report-charts";
import { ReportFilters } from "@/components/reports/report-filters";
import { VIEW_COLOR, exportHref, rangeLabel } from "@/components/reports/report-text";
import { EmptyReport, HistoryNote, StatTile } from "@/components/reports/stat-tile";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getMerchantDetail, getMerchantReport, MERCHANT_LIST_LIMIT, type MerchantDetail } from "@/lib/data/report-pages";
import { dayLabel, formatMonthLabel } from "@/lib/dates";
import type { ReportPeriod } from "@/lib/finance/reports";
import { formatBps, formatCents, percentBps } from "@/lib/money";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { reportRequest, type ReportSearchParams } from "../request";

export const metadata: Metadata = { title: "Merchants · Reports" };

/** The detail page lists this many line items; the CSV has every one. */
const ITEM_LIMIT = 200;

export default async function MerchantsReportPage({ searchParams }: { searchParams: ReportSearchParams }) {
  const r = await reportRequest(searchParams);

  if (r.merchant) {
    const detail = await getMerchantDetail(r.auth, r.scope, { period: r.period, month: r.month, today: r.today, key: r.merchant });
    return (
      <>
        <ReportFilters
          period={r.period}
          exportHref={detail ? exportHref("merchant", { period: r.period, merchant: r.merchant }) : undefined}
          summary={detail ? `${SCOPE_LABELS[r.scope]} · ${rangeLabel(detail.range)}` : SCOPE_LABELS[r.scope]}
        />
        <BackLink period={r.period} />
        {detail ? (
          <MerchantDetailView detail={detail} currency={r.currency} />
        ) : (
          <EmptyReport>Nothing from this merchant in this period and view.</EmptyReport>
        )}
      </>
    );
  }

  const { range, rows, totalCents, givenBack, accountCount } = await getMerchantReport(r.auth, r.scope, r);
  return (
    <>
      <ReportFilters
        period={r.period}
        exportHref={rows.length ? exportHref("merchants", { period: r.period }) : undefined}
        summary={`${SCOPE_LABELS[r.scope]} · ${rangeLabel(range)}`}
      />
      <HistoryNote historyStart={range.historyStart} label={range.historyStart ? formatMonthLabel(range.historyStart) : ""} />
      {rows.length === 0 ? (
        <EmptyReport>{accountCount ? "No spending in this period." : "No accounts in this view yet."}</EmptyReport>
      ) : (
        <div className="grid gap-4">
          <p className="text-sm text-muted-foreground">
            {formatCents(totalCents, { currency: r.currency, hideCents: true })} of spending at {rows.length} merchant
            {rows.length === 1 ? "" : "s"}. Refunds count against the merchant they came from; income and money set aside aren&apos;t
            spending.
            {givenBack.count > 0 &&
              ` ${givenBack.count === 1 ? "One more merchant" : `${givenBack.count} more merchants`} gave back ${formatCents(-givenBack.cents, { currency: r.currency, hideCents: true })} more than ${givenBack.count === 1 ? "it" : "they"} took, which the total counts.`}
          </p>
          <MerchantList rows={rows.slice(0, MERCHANT_LIST_LIMIT)} totalCount={rows.length} currency={r.currency} period={r.period} />
        </div>
      )}
    </>
  );
}

function BackLink({ period }: { period: ReportPeriod }) {
  return (
    <Button asChild variant="ghost" size="sm" className="-ml-2 mb-2">
      <Link href={period === "12m" ? "/reports/merchants" : `/reports/merchants?period=${period}`}>
        <ArrowLeft /> All merchants
      </Link>
    </Button>
  );
}

function MerchantDetailView({ detail, currency }: { detail: MerchantDetail; currency: string }) {
  const { summary: s, range } = detail;
  const data = s.months.map((month, i) => ({ month, cents: s.cells[i], partial: month === range.partialMonth }));
  const items = detail.items.slice(0, ITEM_LIMIT);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 className="min-w-0 truncate text-lg font-semibold" title={detail.name}>
          {detail.name}
        </h2>
        <Button asChild size="sm" variant="outline">
          <Link href={`/transactions?q=${encodeURIComponent(detail.name)}`}>
            <ExternalLink /> Open in Transactions
          </Link>
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Spent">
          <Money cents={s.spendCents} currency={currency} hideCents />
        </StatTile>
        <StatTile label="Purchases">
          <span className="num">{s.count}</span>
        </StatTile>
        <StatTile label="Average purchase">
          <Money cents={s.averageCents} currency={currency} />
        </StatTile>
        <StatTile label="Per month" sub={range.partialMonth ? "full months" : undefined}>
          {s.monthlyCents === null ? "—" : <Money cents={s.monthlyCents} currency={currency} hideCents />}
        </StatTile>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="gap-4 xl:col-span-2">
          <CardHeader>
            <CardTitle>By month</CardTitle>
            <CardDescription>Spending, refunds taken off</CardDescription>
          </CardHeader>
          <CardContent>
            <MonthBars
              data={data}
              color={VIEW_COLOR.spending}
              currency={currency}
              label={`Spending at ${detail.name} by month`}
              seriesLabel="Spending"
            />
          </CardContent>
        </Card>
        <Card className="gap-3">
          <CardHeader>
            <CardTitle>Categorized as</CardTitle>
          </CardHeader>
          <CardContent>
            {s.categories.length === 0 ? (
              <p className="text-sm text-muted-foreground">None of it counts as spending.</p>
            ) : (
              <ul className="grid gap-2 text-sm">
                {s.categories.map((c) => (
                  <li key={c.key} className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {c.masked && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private:" />}
                      <span className="truncate">{c.label}</span>
                    </span>
                    <span className="flex shrink-0 items-baseline gap-2">
                      <Money cents={c.spendCents} currency={currency} />
                      <span className="num w-12 text-right text-xs text-muted-foreground">
                        {s.spendCents > 0 ? formatBps(percentBps(c.spendCents, s.spendCents), { digits: 0 }) : ""}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
        <div className="px-4 py-3">
          <h2 className="text-base font-semibold">Transactions</h2>
          {detail.items.length > items.length && (
            <p className="text-xs text-muted-foreground">
              The latest {items.length} of {detail.items.length}; the CSV has them all.
            </p>
          )}
        </div>
        <Table className="table-fixed">
          <colgroup>
            <col className="w-24" />
            <col />
            <col className="hidden @2xl:table-column" />
            <col className="hidden @xl:table-column" />
            <col className="w-28" />
          </colgroup>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4 text-xs">Date</TableHead>
              <TableHead className="text-xs">Payee</TableHead>
              <TableHead className={cn("text-xs", "hidden @2xl:table-cell")}>Account</TableHead>
              <TableHead className={cn("text-xs", "hidden @xl:table-cell")}>Category</TableHead>
              <TableHead className="pr-4 text-right text-xs">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((it) => (
              <TableRow key={it.id}>
                <TableCell className="num pl-4 text-muted-foreground">{dayLabel(it.date, true)}</TableCell>
                <TableCell>
                  <div className="truncate" title={it.payee}>
                    {it.payee}
                  </div>
                  <div className="truncate text-xs text-muted-foreground @xl:hidden">{it.categoryLabel}</div>
                </TableCell>
                <TableCell className="hidden truncate text-muted-foreground @2xl:table-cell">{it.accountName}</TableCell>
                <TableCell className="hidden truncate @xl:table-cell">{it.categoryLabel}</TableCell>
                <TableCell className="pr-4 text-right">
                  <Money cents={it.amountCents} currency={currency} tone="flow" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
