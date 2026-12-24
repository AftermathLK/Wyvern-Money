"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { Clock } from "lucide-react";
import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import type { TransactionsPageData } from "@/lib/data/transactions";
import { formatDateShort } from "@/lib/dates";
import { AmountCell, CategoryCell, PayeeCell } from "./cells";
import type { SplitMember } from "./household-split-dialog";
import { RowActions } from "./row-actions";
import type { DialogState, Row } from "./rows";

/** The transactions table's columns: select, date, payee, category, account, amount, menu. */
export function useTransactionColumns(data: TransactionsPageData, members: SplitMember[], onDialog: (d: DialogState) => void) {
  return useMemo<ColumnDef<Row>[]>(
    () => [
      {
        id: "select",
        enableSorting: false,
        header: ({ table }) => (
          <Checkbox
            aria-label="Select all on page"
            checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
            onCheckedChange={(v) => table.toggleAllPageRowsSelected(!!v)}
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            aria-label="Select row"
            disabled={!row.getCanSelect()}
            checked={row.getIsSelected()}
            onCheckedChange={(v) => row.toggleSelected(!!v)}
          />
        ),
      },
      {
        id: "date",
        accessorKey: "date",
        header: "Date",
        cell: ({ row }) => (
          <div className="num text-sm whitespace-nowrap">
            {formatDateShort(row.original.date)}
            {row.original.status === "pending" && (
              <Badge variant="outline" className="ml-1.5 h-4 gap-0.5 px-1 text-[10px] text-sky-400">
                <Clock className="size-2.5" /> Pending
              </Badge>
            )}
          </div>
        ),
      },
      {
        id: "payee",
        accessorKey: "payee",
        header: "Payee",
        cell: ({ row }) => (
          <div className="min-w-0">
            <PayeeCell row={row.original} onReceipts={(tx) => onDialog({ kind: "receipts", tx })} />
            {/* Narrow tables: date + category move under the payee (their columns are hidden). */}
            <div className="mt-1 flex min-w-0 items-center gap-2 @2xl:hidden">
              <span className="num shrink-0 text-xs text-muted-foreground">{formatDateShort(row.original.date)}</span>
              <div className="min-w-0">
                <CategoryCell row={row.original} data={data} onSplit={(tx) => onDialog({ kind: "split", tx })} />
              </div>
            </div>
          </div>
        ),
      },
      {
        id: "category",
        accessorFn: (r) => (r.categoryId ? (data.categoryLabels[r.categoryId] ?? "") : ""),
        header: "Category",
        cell: ({ row }) => <CategoryCell row={row.original} data={data} onSplit={(tx) => onDialog({ kind: "split", tx })} />,
      },
      {
        id: "account",
        accessorKey: "accountName",
        header: "Account",
        cell: ({ row }) => <span className="block truncate text-sm text-muted-foreground">{row.original.accountName}</span>,
      },
      {
        id: "amount",
        accessorKey: "amountCents",
        header: () => <span className="block text-right">Amount</span>,
        cell: ({ row }) => <AmountCell row={row.original} members={members} />,
      },
      {
        id: "actions",
        enableSorting: false,
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => <RowActions row={row.original} onDialog={onDialog} />,
      },
    ],
    [data, members, onDialog],
  );
}
