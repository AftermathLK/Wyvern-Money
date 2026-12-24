"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Money } from "@/components/common/money";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dayLabel } from "@/lib/dates";
import type { MerchantRow, ReportPeriod } from "@/lib/finance/reports";
import { formatBps } from "@/lib/money";
import { cn } from "@/lib/utils";
import { merchantHref } from "./report-text";

const MID = "hidden @xl:table-cell";
const WIDE = "hidden @3xl:table-cell";

/** Merchants ranked by spending, each with a bar for its share of the largest; search filters by name. */
export function MerchantList({
  rows,
  totalCount,
  currency,
  period,
}: {
  rows: MerchantRow[];
  /** All merchants in the period (the list may be capped). */
  totalCount: number;
  currency: string;
  period: ReportPeriod;
}) {
  const [text, setText] = useState("");
  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return needle ? rows.filter((r) => r.name.toLowerCase().includes(needle)) : rows;
  }, [rows, text]);
  const max = rows[0]?.spendCents ?? 1;

  return (
    <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <h2 className="text-base font-semibold">Where the money went</h2>
        <span className="num text-sm text-muted-foreground">{totalCount}</span>
        <div className="relative ml-auto w-full @md:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Find a merchant"
            aria-label="Find a merchant"
            className="h-8 pl-8"
          />
        </div>
      </div>
      <Table className="table-fixed">
        <colgroup>
          <col />
          <col className="w-28 @xl:w-32" />
          <col className="hidden w-24 @xl:table-column" />
          <col className="hidden w-28 @3xl:table-column" />
          <col className="hidden w-28 @3xl:table-column" />
        </colgroup>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-4 text-xs">Merchant</TableHead>
            <TableHead className="text-right text-xs">Spending</TableHead>
            <TableHead className={cn("text-right text-xs", MID)}>Purchases</TableHead>
            <TableHead className={cn("text-right text-xs", WIDE)}>Average</TableHead>
            <TableHead className={cn("pr-4 text-right text-xs", WIDE)}>Last</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell className="py-8 pl-4 text-sm text-muted-foreground">No merchant matches “{text.trim()}”.</TableCell>
              <TableCell />
              <TableCell className={MID} />
              <TableCell className={WIDE} />
              <TableCell className={WIDE} />
            </TableRow>
          ) : (
            shown.map((r) => (
              <TableRow key={r.key} className="relative">
                <TableCell className="pl-4">
                  <Link
                    href={merchantHref(r.key, period)}
                    className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:underline"
                    title={r.name}
                  >
                    {r.name}
                  </Link>
                  <div className="mt-1 flex items-center gap-2">
                    <span
                      className="h-1.5 rounded-full bg-outflow/80"
                      style={{
                        width: `${Math.max(2, (r.spendCents / max) * 100)}%`,
                      }}
                      aria-hidden
                    />
                    <span className="num shrink-0 text-xs text-muted-foreground">{formatBps(r.shareBps)}</span>
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <Money cents={r.spendCents} currency={currency} />
                  <div className="num text-xs text-muted-foreground @xl:hidden">{r.count}×</div>
                </TableCell>
                <TableCell className={cn("num text-right", MID)}>{r.count}</TableCell>
                <TableCell className={cn("text-right", WIDE)}>
                  <Money cents={r.averageCents} currency={currency} />
                </TableCell>
                <TableCell className={cn("num pr-4 text-right text-muted-foreground", WIDE)}>{dayLabel(r.lastDate, true)}</TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {totalCount > rows.length && (
        <p className="border-t border-hairline px-4 py-2.5 text-xs text-muted-foreground">
          Showing the top {rows.length} of {totalCount}; the CSV has them all.
        </p>
      )}
    </div>
  );
}
