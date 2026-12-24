"use client";

import { Lock } from "lucide-react";
import { useMemo, useState } from "react";
import { Money } from "@/components/common/money";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMonthLabel } from "@/lib/dates";
import { UNCATEGORIZED_KEY, VIEW_LABELS, type CategoryMatrix, type CategoryRow } from "@/lib/finance/reports";
import { formatBps, formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { MonthBars, Sparkline } from "./report-charts";
import { VIEW_COLOR, categoryTransactionsHref } from "./report-text";
import { useDrill } from "./use-drill";

const WIDE = "hidden @2xl:table-cell";
const MID = "hidden @xl:table-cell";

/**
 * Category trends: the selected row's months as bars (a bar opens that month's transactions),
 * and every row with its trend, monthly average, total and share.
 */
export function CategoryReport({
  matrix,
  currency,
  partialMonth,
}: {
  matrix: CategoryMatrix;
  currency: string;
  partialMonth: string | null;
}) {
  const rows = useMemo(() => matrix.groups.flatMap((g) => g.rows), [matrix]);
  const [selectedKey, setSelectedKey] = useState(() => [...rows].sort((a, b) => b.total - a.total)[0]?.key ?? null);
  const selected = rows.find((r) => r.key === selectedKey) ?? rows[0];
  const drill = useDrill();
  const viewLabel = VIEW_LABELS[matrix.view].toLowerCase();
  const color = VIEW_COLOR[matrix.view];

  return (
    <div className="grid gap-4">
      {selected && (
        <SelectedCategory
          row={selected}
          months={matrix.months}
          partialMonth={partialMonth}
          currency={currency}
          color={color}
          viewLabel={viewLabel}
          drill={drill}
        />
      )}

      <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
        <div className="flex items-center gap-2 px-4 py-3">
          <h2 className="text-base font-semibold">By category</h2>
          <span className="ml-auto hidden text-xs text-muted-foreground @2xl:inline">Select a row to chart it</span>
        </div>
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4 text-xs">Category</TableHead>
              <TableHead className={cn("text-xs", WIDE)}>Trend</TableHead>
              <TableHead className={cn("text-right text-xs", MID)}>Monthly avg</TableHead>
              <TableHead className="text-right text-xs">Total</TableHead>
              <TableHead className={cn("pr-4 text-right text-xs", WIDE)}>Share</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {matrix.groups.map((g) => (
              <GroupRows
                key={g.key}
                group={g}
                selectedKey={selected?.key ?? null}
                onSelect={setSelectedKey}
                currency={currency}
                // Uncategorized is its own one-row group: a header would only repeat it.
                showGroup={matrix.groups.length > 1 && g.key !== UNCATEGORIZED_KEY}
              />
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="pl-4 font-medium">Total {viewLabel}</TableCell>
              <TableCell className={cn("text-muted-foreground", WIDE)}>
                <Sparkline values={matrix.cells} />
              </TableCell>
              <TableCell className={cn("text-right", MID)}>
                {matrix.average !== null && <Money cents={matrix.average} currency={currency} />}
              </TableCell>
              <TableCell className="text-right">
                <Money cents={matrix.total} currency={currency} />
              </TableCell>
              <TableCell className={cn("pr-4 text-right", WIDE)} />
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </div>
  );
}

function GroupRows({
  group,
  selectedKey,
  onSelect,
  currency,
  showGroup,
}: {
  group: CategoryMatrix["groups"][number];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  currency: string;
  showGroup: boolean;
}) {
  return (
    <>
      {showGroup && (
        // A group header uses every column (hidden ones hide with it) instead of a colSpan.
        <TableRow className="bg-muted/30 hover:bg-muted/30">
          <TableCell className="pl-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">{group.label}</TableCell>
          <TableCell className={WIDE} />
          <TableCell className={cn("text-right text-xs text-muted-foreground", MID)}>
            {group.average !== null && <Money cents={group.average} currency={currency} />}
          </TableCell>
          <TableCell className="text-right text-xs text-muted-foreground">
            <Money cents={group.total} currency={currency} />
          </TableCell>
          <TableCell className={cn("num pr-4 text-right text-xs text-muted-foreground", WIDE)}>{formatBps(group.shareBps)}</TableCell>
        </TableRow>
      )}
      {group.rows.map((r) => {
        const isSel = r.key === selectedKey;
        return (
          <TableRow key={r.key} data-state={isSel ? "selected" : undefined} className="cursor-pointer" onClick={() => onSelect(r.key)}>
            <TableCell className="max-w-0 pl-4">
              <button
                type="button"
                aria-pressed={isSel}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(r.key);
                }}
                className="flex w-full min-w-0 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {r.masked && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private:" />}
                <span className={cn("truncate", isSel && "font-medium")} title={r.label}>
                  {r.label}
                </span>
              </button>
            </TableCell>
            <TableCell className={cn("text-muted-foreground", WIDE)}>
              <Sparkline values={r.cells} />
            </TableCell>
            <TableCell className={cn("text-right", MID)}>{r.average !== null && <Money cents={r.average} currency={currency} />}</TableCell>
            <TableCell className="text-right">
              <Money cents={r.total} currency={currency} />
            </TableCell>
            <TableCell className={cn("num pr-4 text-right text-muted-foreground", WIDE)}>{formatBps(r.shareBps)}</TableCell>
          </TableRow>
        );
      })}
    </>
  );
}

function SelectedCategory({
  row,
  months,
  partialMonth,
  currency,
  color,
  viewLabel,
  drill,
}: {
  row: CategoryRow;
  months: string[];
  partialMonth: string | null;
  currency: string;
  color: string;
  viewLabel: string;
  drill: ReturnType<typeof useDrill>;
}) {
  const href = categoryTransactionsHref(row);
  const data = months.map((month, i) => ({
    month,
    cents: row.cells[i],
    partial: month === partialMonth,
  }));
  const facts = [
    row.average !== null ? `${formatCents(row.average, { currency, hideCents: true })} a month on average` : null,
    `${formatCents(row.total, { currency, hideCents: true })} over the period`,
    `${formatBps(row.shareBps)} of ${viewLabel}`,
  ].filter(Boolean);
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {row.label}
          {drill.pending && <Spinner className="size-4 text-muted-foreground" />}
        </CardTitle>
        <CardDescription>
          {!row.uncategorized && `${row.groupLabel} · `}
          {facts.join(" · ")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        <MonthBars
          data={data}
          color={color}
          currency={currency}
          label={`${row.label} by month`}
          seriesLabel={row.label}
          onSelect={href ? (month) => drill.go(month, href) : undefined}
        />
        <p className="text-xs text-muted-foreground">
          {href
            ? `Select a month's bar to open its transactions${partialMonth ? `; ${formatMonthLabel(partialMonth, "short")} is so far` : ""}.`
            : "Another member's personal categories stay private: only their total is shown."}
        </p>
      </CardContent>
    </Card>
  );
}
