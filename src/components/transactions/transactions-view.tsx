"use client";

import { getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable, type RowSelectionState, type SortingState } from "@tanstack/react-table";
import { CircleDot, FileUp, Layers, Plus, Search, Undo2, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import type { TransactionsPageData } from "@/lib/data/transactions";
import type { SplitShares } from "@/lib/db/schema/types";
import { formatMonthLabel, type ISODate, type ISOMonth } from "@/lib/dates";
import { SCOPE_LABELS, type Scope } from "@/lib/scope";
import { BulkBar } from "./bulk-bar";
import { useTransactionColumns } from "./columns";
import type { SplitMember } from "./household-split-dialog";
import { flowTotals, inCashFlowView, matchesFilters, NO_FILTERS, type DialogState, type Row, type RowFilters, type StatusFilter } from "./rows";
import { FlowTiles, TransactionsToolbar } from "./toolbar";
import { TransactionDialogs } from "./transaction-dialogs";
import { TransactionsTable } from "./transactions-table";

export function TransactionsView({
  data,
  members,
  householdDefault,
  scope,
  month,
  query,
  initialStatus,
  initialAccountIds = [],
  initialCategoryId,
  initialAdd = false,
  refunds,
  today,
  currency,
}: {
  data: TransactionsPageData;
  members: SplitMember[];
  householdDefault: SplitShares;
  scope: Scope;
  month: ISOMonth;
  query: string | null;
  initialStatus: StatusFilter;
  initialAccountIds?: string[];
  /** From Reports: open filtered to one category (ignored unless it is one the viewer can pick). */
  initialCategoryId?: string;
  /** From an account's menu: open "Add a transaction" for its account (`?add=1`). */
  initialAdd?: boolean;
  /** Expected refunds in this scope, and how many may have come back. */
  refunds: { open: number; arrived: number };
  /** The household's today: the latest date an entry can have. */
  today: ISODate;
  /** The household's. */
  currency: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [filters, setFilters] = useState<RowFilters>(() => ({
    ...NO_FILTERS,
    status: initialStatus,
    accountIds: initialAccountIds.filter((id) => data.accounts.some((a) => a.id === id)),
    categoryId: initialCategoryId && data.categoryLabels[initialCategoryId] ? initialCategoryId : undefined,
  }));
  const [sorting, setSorting] = useState<SortingState>([{ id: "date", desc: true }]);
  /** Show the rows of accounts left out of cash flow (they're hidden until asked for). */
  const [showOutside, setShowOutside] = useState(false);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [dialog, setDialog] = useState<DialogState>(() =>
    initialAdd ? { kind: "entry", target: { mode: "add", accountId: initialAccountIds[0] } } : null,
  );

  // The add link opens the form once: drop `add` from the address (through the router, which would
  // otherwise put it back on its next refresh) so a reload doesn't reopen it. Same key: the form stays.
  useEffect(() => {
    if (!initialAdd) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("add");
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [initialAdd, router, pathname]);

  const accountById = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data.accounts]);
  /** Accounts an entry can go to: the caller edits them and they show in pickers. */
  const canAdd = useMemo(() => data.accounts.some((a) => a.accessLevel !== "viewer" && !a.isHidden), [data.accounts]);

  const rows: Row[] = useMemo(
    () =>
      data.transactions.map((t) => {
        const acct = accountById.get(t.accountId);
        return { ...t, accountName: acct?.name ?? "—", editable: !!acct && acct.accessLevel !== "viewer" };
      }),
    [data.transactions, accountById],
  );
  const outside = useMemo(() => new Set(data.accounts.filter((a) => !a.countsInCashFlow).map((a) => a.id)), [data.accounts]);
  const inView = useMemo(
    () => rows.filter((r) => inCashFlowView(r, outside, showOutside, filters.accountIds)),
    [rows, outside, showOutside, filters.accountIds],
  );
  /** Rows the switch decides about: of an account left out of cash flow that isn't picked in the filter. */
  const outsideCount = useMemo(
    () => rows.filter((r) => outside.has(r.accountId) && !filters.accountIds.includes(r.accountId)).length,
    [rows, outside, filters.accountIds],
  );
  const filtered = useMemo(() => inView.filter((r) => matchesFilters(r, filters, data.categoryLabels)), [inView, filters, data.categoryLabels]);
  const totals = useMemo(() => flowTotals(filtered, currency), [filtered, currency]);
  const reviewCount = useMemo(() => inView.filter((r) => r.needsReview).length, [inView]);
  const columns = useTransactionColumns(data, members, setDialog);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table v8 is not React-Compiler memoizable; the component opts out.
  const table = useReactTable({
    data: filtered,
    columns,
    state: { sorting, rowSelection },
    getRowId: (r) => r.id,
    enableRowSelection: (row) => row.original.editable,
    onSortingChange: setSorting,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    autoResetPageIndex: true,
    initialState: { pagination: { pageSize: 50 } },
  });

  const selectedIds = useMemo(() => filtered.filter((r) => rowSelection[r.id]).map((r) => r.id), [filtered, rowSelection]);
  const clearSelection = () => setRowSelection({});

  return (
    <>
      <PageHeader
        title="Transactions"
        description={
          data.mode === "search" ? `${SCOPE_LABELS[scope]} · results for “${query}” across all months` : `${SCOPE_LABELS[scope]} · ${formatMonthLabel(month)}`
        }
        actions={
          <>
            {reviewCount > 0 && filters.status !== "review" && (
              <Button size="sm" variant="outline" className="border-warning/40 text-warning" onClick={() => setFilters({ ...filters, status: "review" })}>
                <CircleDot /> {reviewCount} need review
              </Button>
            )}
            {refunds.open > 0 && (
              <Button size="sm" variant="outline" asChild className={refunds.arrived ? "border-inflow/40 text-inflow" : undefined}>
                <Link href="/transactions/refunds">
                  <Undo2 /> {refunds.arrived ? `${refunds.arrived} refund${refunds.arrived === 1 ? "" : "s"} back?` : `${refunds.open} refund${refunds.open === 1 ? "" : "s"} expected`}
                </Link>
              </Button>
            )}
            <Button size="sm" variant="outline" asChild>
              <Link href="/transactions/review">
                <Layers /> Review one by one
              </Link>
            </Button>
            {canAdd && (
              <Button
                size="sm"
                onClick={() =>
                  setDialog({ kind: "entry", target: { mode: "add", accountId: filters.accountIds.length === 1 ? filters.accountIds[0] : undefined } })
                }
              >
                <Plus /> Add transaction
              </Button>
            )}
            <Button size="sm" variant="ghost" asChild>
              <Link href="/import">
                <FileUp /> Import CSV
              </Link>
            </Button>
          </>
        }
      />

      {data.mode === "month" && data.truncated && (
        <p className="mb-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm">
          This month has more transactions than fit here: these are the {data.transactions.length.toLocaleString("en-US")} newest. Search finds the others, and
          reports and budgets count them all.
        </p>
      )}

      {data.mode === "search" && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-networth/25 bg-networth-muted/40 px-3 py-2 text-sm">
          <Search className="size-4 text-networth" />
          <span className="min-w-0 flex-1 truncate">
            Searching all months for <strong>“{query}”</strong>
            {data.truncated && " — showing the 500 most recent matches"}
          </span>
          <Button size="xs" variant="ghost" onClick={() => router.push(pathname)}>
            <X /> Clear
          </Button>
        </div>
      )}

      <FlowTiles totals={totals} />
      <TransactionsToolbar
        data={data}
        filters={filters}
        onChange={setFilters}
        shown={filtered.length}
        total={inView.length}
        outside={{ count: outsideCount, shown: showOutside, onToggle: () => setShowOutside((v) => !v) }}
      />
      <TransactionsTable table={table} data={data} rowCount={rows.length} />
      <BulkBar
        table={table}
        selectedIds={selectedIds}
        editableCount={filtered.filter((r) => r.editable).length}
        shownCount={filtered.length}
        categoryOptions={data.categoryOptions}
        onDialog={setDialog}
        onClear={clearSelection}
      />
      <TransactionDialogs
        dialog={dialog}
        onClose={() => setDialog(null)}
        data={data}
        rows={rows}
        members={members}
        householdDefault={householdDefault}
        today={today}
        shownMonth={data.mode === "month" ? month : null}
        onBulkDone={clearSelection}
      />
    </>
  );
}
