import type { Metadata } from "next";
import { Money } from "@/components/common/money";
import { CustomReportBuilder } from "@/components/reports/custom-report-builder";
import { CustomResults } from "@/components/reports/custom-results";
import { rangeLabel, targetNote } from "@/components/reports/report-text";
import { EmptyReport, HistoryNote, StatTile } from "@/components/reports/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getCustomChoices, getCustomReport } from "@/lib/data/report-pages";
import { getSavedReport, listSavedReports } from "@/lib/data/saved-reports";
import { dayLabel, formatMonthLabel } from "@/lib/dates";
import { CUSTOM_GROUP_LABELS, DEFAULT_CUSTOM, encodeCustomDefinition, hasFilters, parseCustomDefinition } from "@/lib/finance/custom-report";
import { VIEW_LABELS } from "@/lib/finance/reports";
import { formatCents } from "@/lib/money";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { reportRequest, type ReportSearchParams } from "../request";

export const metadata: Metadata = { title: "Custom · Reports" };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default async function CustomReportPage({ searchParams }: { searchParams: ReportSearchParams }) {
  const r = await reportRequest(searchParams);
  const sp = await searchParams;
  const reportId = one(sp.report);
  const saved = reportId ? await getSavedReport(r.auth, reportId) : null;
  const raw = one(sp.r);
  const def = raw ? parseCustomDefinition(raw) : saved ? saved.definition : DEFAULT_CUSTOM;
  // A saved report reads its own accounts; a new one, the view you're in.
  const runScope = saved ? saved.definition.scope : r.scope;
  const [choices, data, list] = await Promise.all([
    getCustomChoices(r.auth, runScope, r.today),
    getCustomReport(r.auth, runScope, def, { month: r.month, today: r.today, drill: one(sp.drill)?.slice(0, 300) ?? null }),
    listSavedReports(r.auth),
  ]);
  const { range, report, drill } = data;
  const dirty = !!saved && encodeCustomDefinition(def) !== encodeCustomDefinition(saved.definition);
  const money = (c: number) => formatCents(c, { currency: r.currency, hideCents: true });
  const runScopeLabel = saved
    ? saved.scope === "family"
      ? "A family report: shared accounts only"
      : `Reads ${SCOPE_LABELS[runScope]}, as saved`
    : `${SCOPE_LABELS[runScope]} · ${rangeLabel(range)}`;

  const tiles = (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatTile label={VIEW_LABELS[def.view]} sub={saved ? rangeLabel(range) : undefined}>
        <Money cents={report.total} currency={r.currency} hideCents />
      </StatTile>
      <StatTile label="Lines" sub="a split charge counts each part">
        <span className="num">{report.count}</span>
      </StatTile>
      {saved?.target && (
        <StatTile label={saved.target.direction === "under" ? "Stay under" : "Reach"} sub={targetNote(saved.target, report.total, money)}>
          <Money cents={saved.target.cents} currency={r.currency} hideCents />
        </StatTile>
      )}
    </div>
  );

  return (
    <>
      {reportId && !saved && (
        <p className="mb-3 rounded-lg border border-hairline bg-muted/40 px-3 py-2 text-sm text-muted-foreground">Unknown report. Showing a new one instead.</p>
      )}
      <CustomReportBuilder
        def={def}
        choices={choices}
        saved={saved ? { id: saved.id, name: saved.name, scope: saved.scope, target: saved.target } : null}
        savedList={list.map((x) => ({ id: x.id, name: x.name, scope: x.scope, watching: x.target !== null }))}
        dirty={dirty}
        runScopeLabel={runScopeLabel}
      />
      <HistoryNote historyStart={range.historyStart} label={range.historyStart ? formatMonthLabel(range.historyStart) : ""} />

      {report.count === 0 ? (
        <div className="grid gap-4">
          {saved?.target && tiles}
          <EmptyReport>
          {data.accountCount
            ? hasFilters(def)
              ? "Nothing in this period matches these filters."
              : `No ${VIEW_LABELS[def.view].toLowerCase()} in this period.`
            : "No accounts in this view yet: link or add one to see reports."}
          </EmptyReport>
        </div>
      ) : (
        <div className="grid gap-4">
          {tiles}

          <section className="@container rounded-xl border border-hairline bg-card p-3">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 px-2">
              <h2 className="text-base font-semibold">By {CUSTOM_GROUP_LABELS[def.groupBy].toLowerCase()}</h2>
              <span className="text-xs text-muted-foreground">Click a row to list its lines</span>
            </div>
            {report.overlaps && (
              <p className="mb-2 px-2 text-xs text-muted-foreground">
                Some lines have more than one tag and count under each, so these rows add to {money(report.rows.reduce((n, x) => n + x.total, 0))}, more
                than the {money(report.total)} total.
              </p>
            )}
            <CustomResults rows={report.rows} view={def.view} groupBy={def.groupBy} total={report.total} currency={r.currency} drill={drill?.key ?? null} />
          </section>

          {drill && (
            <section className="@container overflow-hidden rounded-xl border border-hairline bg-card" aria-label={`Lines in ${drill.label}`}>
              <div className="px-4 py-3">
                <h2 className="text-base font-semibold">{def.groupBy === "month" ? formatMonthLabel(drill.label) : drill.label}</h2>
                <p className="text-xs text-muted-foreground">
                  {drill.hidden
                    ? "Another member's personal categories: counted in the total, but their lines aren't shown."
                    : drill.cut
                      ? `The latest ${drill.items.length} of ${drill.total} lines.`
                      : `${drill.total} line${drill.total === 1 ? "" : "s"}, as the bank shows them (money out is negative).`}
                </p>
              </div>
              {!drill.hidden && (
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
                    {drill.items.map((it) => (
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
                          <Money cents={it.amountCents} currency={r.currency} tone="flow" />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          )}
          <p className="text-xs text-muted-foreground">
            With no filters and grouped by category, this is the Categories report. Transfers between your own accounts and excluded
            transactions are never counted; tax tags belong to the Taxes page and aren&apos;t offered here.
          </p>
        </div>
      )}
    </>
  );
}
