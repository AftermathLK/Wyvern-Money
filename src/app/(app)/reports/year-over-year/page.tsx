import type { Metadata } from "next";
import { Lock } from "lucide-react";
import { Money } from "@/components/common/money";
import { YoyBars } from "@/components/reports/report-charts";
import { ReportFilters } from "@/components/reports/report-filters";
import { VIEW_COLOR, exportHref } from "@/components/reports/report-text";
import { EmptyReport, StatTile } from "@/components/reports/stat-tile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getYoyReport } from "@/lib/data/report-pages";
import { dayLabel, formatMonthLabel, monthTick } from "@/lib/dates";
import { VIEW_LABELS, type FlowView } from "@/lib/finance/reports";
import { formatBps, formatCents } from "@/lib/money";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { reportRequest, type ReportSearchParams } from "../request";

export const metadata: Metadata = { title: "Year over year · Reports" };

const VIEWS: readonly FlowView[] = ["spending", "income"];
const WIDE = "hidden @2xl:table-cell";

function Change({ cents, bps, currency }: { cents: number; bps: number | null; currency: string }) {
  return (
    <>
      <Money cents={cents} currency={currency} signDisplay="exceptZero" />
      <div className="num text-xs text-muted-foreground">{bps === null ? "new" : formatBps(bps, { signDisplay: "exceptZero" })}</div>
    </>
  );
}

export default async function YearOverYearPage({ searchParams }: { searchParams: ReportSearchParams }) {
  const r = await reportRequest(searchParams);
  const view = VIEWS.includes(r.view) ? r.view : "spending";
  const {
    window: w,
    months,
    comparison: c,
    firstDataMonth,
    accountCount,
  } = await getYoyReport(r.auth, r.scope, {
    month: r.month,
    today: r.today,
    view,
  });
  const last = w.year - 1;
  const label = VIEW_LABELS[view];
  const stretch = `Jan 1 – ${dayLabel(w.thisTo)}`;
  const empty = c.rows.length === 0;
  const lastYearShort = firstDataMonth !== null && firstDataMonth > `${last}-01`;
  // History starts after the compared stretch of last year: there is nothing to compare with.
  const nothingLastYear = firstDataMonth !== null && firstDataMonth > w.lastTo.slice(0, 7) && c.rows.every((x) => x.lastCents === 0);

  return (
    <>
      <ReportFilters
        view={view}
        views={VIEWS}
        exportHref={empty ? undefined : exportHref("year-over-year", { view })}
        summary={`${SCOPE_LABELS[r.scope]} · ${stretch}, ${w.year} against ${last}`}
      />
      {lastYearShort && !empty && !nothingLastYear && (
        <p className="-mt-2 mb-4 text-xs text-muted-foreground">
          Your history starts in {formatMonthLabel(firstDataMonth!)}, so {last}
          &apos;s figures before then are missing.
        </p>
      )}

      {empty ? (
        <EmptyReport>
          {accountCount
            ? `No ${label.toLowerCase()} in ${w.year} or ${last} up to ${dayLabel(w.thisTo)}.`
            : "No accounts in this view yet."}
        </EmptyReport>
      ) : (
        <div className="grid gap-4">
          {nothingLastYear ? (
            <EmptyReport>
              Nothing from {last} up to {dayLabel(w.lastTo)} to compare with: your history starts in {formatMonthLabel(firstDataMonth!)}.
              Importing older statements fills it in.
            </EmptyReport>
          ) : (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
              <StatTile label={`${label} · ${w.year}`} sub={`${stretch}${w.partial ? " (today)" : ""}`}>
                <Money cents={c.thisCents} currency={r.currency} hideCents />
              </StatTile>
              <StatTile label={`${label} · ${last}`} sub={`Jan 1 – ${dayLabel(w.lastTo)}`}>
                <Money cents={c.lastCents} currency={r.currency} hideCents />
              </StatTile>
              <StatTile
                label="Change"
                className="col-span-2 lg:col-span-1"
                sub={
                  c.changeBps === null
                    ? `nothing in ${last} to compare`
                    : `${formatBps(c.changeBps, { signDisplay: "exceptZero" })} on ${last}`
                }
              >
                <Money cents={c.changeCents} currency={r.currency} hideCents signDisplay="exceptZero" />
              </StatTile>
            </div>
          )}

          <Card className="gap-4">
            <CardHeader>
              <CardTitle>{label} by month</CardTitle>
              <CardDescription>
                {w.year} against {last}
                {w.partial ? `; ${monthTick(w.month)} ${w.year} is so far (lighter)` : ""}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <YoyBars months={months} year={w.year} color={VIEW_COLOR[view]} currency={r.currency} seriesLabel={label} />
              <details className="group text-sm">
                <summary className="cursor-pointer text-xs text-muted-foreground select-none hover:text-foreground">
                  Show the numbers
                </summary>
                <Table className="mt-2">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="text-xs">Month</TableHead>
                      <TableHead className="text-right text-xs">{last}</TableHead>
                      <TableHead className="text-right text-xs">{w.year}</TableHead>
                      <TableHead className="text-right text-xs">Change</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {months.map((m) => (
                      <TableRow key={m.month}>
                        <TableCell>
                          {monthTick(m.month)}
                          {m.partial && <span className="ml-1.5 text-xs text-muted-foreground">so far</span>}
                        </TableCell>
                        <TableCell className="text-right">
                          <Money cents={m.lastCents} currency={r.currency} />
                        </TableCell>
                        <TableCell className="text-right">
                          {m.thisCents === null ? "—" : <Money cents={m.thisCents} currency={r.currency} />}
                        </TableCell>
                        <TableCell className="text-right">
                          {m.thisCents === null ? (
                            "—"
                          ) : (
                            <Money cents={m.thisCents - m.lastCents} currency={r.currency} signDisplay="exceptZero" />
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </details>
            </CardContent>
          </Card>

          {!nothingLastYear && (
            <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
              <div className="px-4 py-3">
                <h2 className="text-base font-semibold">By category</h2>
                <p className="text-sm text-muted-foreground">{stretch} in each year, biggest change first</p>
              </div>
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-4 text-xs">Category</TableHead>
                    <TableHead className={cn("text-right text-xs", WIDE)}>{last}</TableHead>
                    <TableHead className="text-right text-xs">{w.year}</TableHead>
                    <TableHead className="pr-4 text-right text-xs">Change</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {c.rows.map((row) => (
                    <TableRow key={row.key}>
                      <TableCell className="max-w-0 pl-4">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {row.masked && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private:" />}
                          <span className="truncate" title={row.label}>
                            {row.label}
                          </span>
                        </div>
                        {!row.uncategorized && <div className="truncate text-xs text-muted-foreground">{row.groupLabel}</div>}
                        <div className="text-xs text-muted-foreground @2xl:hidden">
                          {last}: {formatCents(row.lastCents, { currency: r.currency })}
                        </div>
                      </TableCell>
                      <TableCell className={cn("text-right", WIDE)}>
                        <Money cents={row.lastCents} currency={r.currency} />
                      </TableCell>
                      <TableCell className="text-right">
                        <Money cents={row.thisCents} currency={r.currency} />
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <Change cents={row.changeCents} bps={row.changeBps} currency={r.currency} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="pl-4 font-medium">Total</TableCell>
                    <TableCell className={cn("text-right", WIDE)}>
                      <Money cents={c.lastCents} currency={r.currency} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Money cents={c.thisCents} currency={r.currency} />
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <Change cents={c.changeCents} bps={c.changeBps} currency={r.currency} />
                    </TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
