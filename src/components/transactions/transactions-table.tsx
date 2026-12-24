"use client";

import { flexRender, type Table as TableInstance } from "@tanstack/react-table";
import { ArrowLeftRight, ArrowUpDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { TransactionsPageData } from "@/lib/data/transactions";
import { cn } from "@/lib/utils";
import { COLUMN_VISIBILITY } from "./cells";
import type { Row } from "./rows";

/** The table itself (or the empty state when the month or search has no rows at all), with paging. */
export function TransactionsTable({ table, data, rowCount }: { table: TableInstance<Row>; data: TransactionsPageData; rowCount: number }) {
  if (rowCount === 0) {
    return (
      <Empty className="border border-dashed border-hairline">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ArrowLeftRight />
          </EmptyMedia>
          <EmptyTitle>{data.mode === "search" ? "No matches" : "No transactions this month"}</EmptyTitle>
          <EmptyDescription>
            {data.accounts.length === 0
              ? "No accounts are visible in this scope."
              : data.mode === "search"
                ? "Try a different search term."
                : "Pick another month, or switch scope to see more."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
      <Table className="table-fixed">
        <colgroup>
          <col className="w-9 @2xl:w-10" />
          <col className="hidden w-28 @2xl:table-column" />
          <col />
          <col className="hidden w-36 @2xl:table-column @4xl:w-44 @6xl:w-52" />
          <col className="hidden w-44 @5xl:table-column" />
          <col className="w-24 @2xl:w-32" />
          <col className="w-9 @2xl:w-10" />
        </colgroup>
        <TableHeader>
          {table.getHeaderGroups().map((hg) => (
            <TableRow key={hg.id} className="hover:bg-transparent">
              {hg.headers.map((h) => (
                <TableHead key={h.id} className={cn("text-xs", COLUMN_VISIBILITY[h.column.id])}>
                  {h.isPlaceholder ? null : h.column.getCanSort() ? (
                    <button
                      type="button"
                      onClick={h.column.getToggleSortingHandler()}
                      className={cn("inline-flex items-center gap-1 hover:text-foreground", h.column.id === "amount" && "w-full justify-end")}
                    >
                      {flexRender(h.column.columnDef.header, h.getContext())}
                      <ArrowUpDown className={cn("size-3", h.column.getIsSorted() ? "opacity-100" : "opacity-30")} />
                    </button>
                  ) : (
                    flexRender(h.column.columnDef.header, h.getContext())
                  )}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                No transactions match these filters.
              </TableCell>
            </TableRow>
          ) : (
            table.getRowModel().rows.map((row) => (
              <TableRow
                key={row.id}
                data-state={row.getIsSelected() ? "selected" : undefined}
                className={cn(row.original.needsReview && "bg-warning-muted/30")}
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id} className={cn("py-2 align-middle", COLUMN_VISIBILITY[cell.column.id])}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {table.getPageCount() > 1 && (
        <div className="flex items-center justify-between border-t border-hairline px-3 py-2 text-xs text-muted-foreground">
          <span className="num">
            Page {table.getState().pagination.pageIndex + 1} of {table.getPageCount()}
          </span>
          <div className="flex gap-1">
            <Button size="icon-sm" variant="ghost" aria-label="Previous page" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>
              <ChevronLeft />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Next page" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>
              <ChevronRight />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
