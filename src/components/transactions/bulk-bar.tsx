"use client";

import type { Table as TableInstance } from "@tanstack/react-table";
import { Ban, CheckCheck, MoreHorizontal, Scale, Tags, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { bulkCategorizeAction, markReviewedAction, setExcludedAction } from "@/lib/actions/transactions";
import type { CategoryOption } from "@/lib/data/transactions";
import { inBatches } from "@/lib/in-batches";
import { CategoryPicker } from "./category-picker";
import type { DialogState, Row } from "./rows";
import { useRunner } from "./use-runner";

/** What to do with the selected rows: categorize, mark reviewed, split ratio, exclude or include. */
export function BulkBar({
  table,
  selectedIds,
  editableCount,
  shownCount,
  categoryOptions,
  onDialog,
  onClear,
}: {
  table: TableInstance<Row>;
  selectedIds: string[];
  /** Editable rows among those the filters show ("Select all N"). */
  editableCount: number;
  shownCount: number;
  categoryOptions: CategoryOption[];
  onDialog: (d: DialogState) => void;
  onClear: () => void;
}) {
  const { pending, run } = useRunner();
  if (!selectedIds.length) return null;
  // Split ones keep their parts' categories. All split: sent as they are, and the answer says why nothing happens.
  const unsplit = selectedIds.filter((id) => !table.getRow(id, true).original.isSplit);
  return (
    <div className="sticky bottom-20 z-40 mx-auto mt-4 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-xl border border-hairline bg-popover/95 p-2 shadow-xl backdrop-blur md:bottom-6">
      <span className="num px-2 text-sm font-medium">{selectedIds.length} selected</span>
      {table.getIsAllPageRowsSelected() && !table.getIsAllRowsSelected() && shownCount > selectedIds.length && (
        <Button size="xs" variant="link" onClick={() => table.toggleAllRowsSelected(true)}>
          Select all {editableCount}
        </Button>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <CategoryPicker
          options={categoryOptions}
          value={undefined}
          align="end"
          onChange={(id) =>
            run(async () => {
              const res = await inBatches(unsplit.length ? unsplit : selectedIds, (ids) => bulkCategorizeAction({ ids, categoryId: id }));
              if (res.ok) onClear();
              return res;
            }, "Categorized.")
          }
        >
          <Button size="sm" disabled={pending}>
            {pending ? <Spinner /> : <Tags />} Categorize
          </Button>
        </CategoryPicker>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => inBatches(selectedIds, (ids) => markReviewedAction({ ids })), "Marked reviewed.")}>
          <CheckCheck /> Reviewed
        </Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => onDialog({ kind: "household", ids: selectedIds, initial: null })}>
          <Scale /> Split ratio
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="outline" aria-label="More bulk actions" disabled={pending}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => run(() => inBatches(selectedIds, (ids) => setExcludedAction({ ids, isExcluded: true })), "Excluded.")}>
              <Ban /> Exclude from totals
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run(() => inBatches(selectedIds, (ids) => setExcludedAction({ ids, isExcluded: false })), "Included.")}>
              <CheckCheck /> Include in totals
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="icon-sm" variant="ghost" aria-label="Clear selection" onClick={onClear}>
          <X />
        </Button>
      </div>
    </div>
  );
}
