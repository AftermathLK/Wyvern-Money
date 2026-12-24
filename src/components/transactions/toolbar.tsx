"use client";

import { ArrowDownLeft, ArrowUpRight, Eye, EyeOff, Filter, Landmark, Search, Tags, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { TransactionsPageData } from "@/lib/data/transactions";
import { cn } from "@/lib/utils";
import { CategoryPicker } from "./category-picker";
import { filtersActive, NO_FILTERS, STATUS_FILTERS, type Direction, type flowTotals, type RowFilters, type StatusFilter } from "./rows";

/** Inflow, outflow and net of what the filters show. */
export function FlowTiles({ totals }: { totals: ReturnType<typeof flowTotals> }) {
  const { currency, leftOut } = totals;
  return (
    <div className="mb-4 grid grid-cols-3 gap-3">
      <div className="rounded-xl border border-hairline bg-card px-3 py-2.5 sm:px-4">
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <ArrowDownLeft className="size-3 text-inflow" /> Inflow
        </div>
        <Money cents={totals.inflow} currency={currency} tone="flow" className="text-base font-semibold sm:text-lg" />
      </div>
      <div className="rounded-xl border border-hairline bg-card px-3 py-2.5 sm:px-4">
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <ArrowUpRight className="size-3 text-outflow" /> Outflow
        </div>
        <Money cents={totals.outflow} currency={currency} tone="flow" className="text-base font-semibold sm:text-lg" />
      </div>
      <div className="rounded-xl border border-hairline bg-card px-3 py-2.5 sm:px-4">
        <div className="text-xs text-muted-foreground">Net</div>
        <Money cents={totals.net} currency={currency} tone="flow" className="text-base font-semibold sm:text-lg" />
      </div>
      {leftOut > 0 && (
        <p className="col-span-3 text-xs text-muted-foreground">
          Added up in {currency}: <span className="num">{leftOut}</span> in another currency {leftOut === 1 ? "isn't" : "aren't"} counted here.
        </p>
      )}
    </div>
  );
}

/**
 * Filter box, status, direction, accounts and category, with "Reset", the switch for rows of accounts left out of
 * cash flow and the shown count.
 */
export function TransactionsToolbar({
  data,
  filters,
  onChange,
  shown,
  total,
  outside,
}: {
  data: TransactionsPageData;
  filters: RowFilters;
  onChange: (f: RowFilters) => void;
  shown: number;
  total: number;
  /** Rows of accounts that don't count in cash flow (not picked in the filter), and whether they show. */
  outside: { count: number; shown: boolean; onToggle: () => void };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const set = (patch: Partial<RowFilters>) => onChange({ ...filters, ...patch });
  const { text, status, direction, accountIds, categoryId } = filters;
  const searchAll = () => router.push(`${pathname}?q=${encodeURIComponent(text.trim())}`);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div className="relative min-w-48 flex-1 sm:max-w-xs">
        <Filter className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={text}
          onChange={(e) => set({ text: e.target.value })}
          placeholder={data.mode === "search" ? "Filter results" : "Filter this month"}
          className="h-8 pl-8"
          aria-label="Filter transactions"
          onKeyDown={(e) => {
            if (e.key === "Enter" && text.trim() && data.mode === "month") searchAll();
          }}
        />
      </div>
      {text.trim() && data.mode === "month" && (
        <Button size="sm" variant="ghost" onClick={searchAll}>
          <Search /> All months
        </Button>
      )}
      <Select value={status} onValueChange={(v) => set({ status: v as StatusFilter })}>
        <SelectTrigger size="sm" className="w-40" aria-label="Status filter">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(STATUS_FILTERS).map(([k, l]) => (
            <SelectItem key={k} value={k}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={direction} onValueChange={(v) => set({ direction: v as Direction })}>
        <SelectTrigger size="sm" className="w-28" aria-label="Direction filter">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">In &amp; out</SelectItem>
          <SelectItem value="in">Inflow</SelectItem>
          <SelectItem value="out">Outflow</SelectItem>
        </SelectContent>
      </Select>
      <Popover>
        <PopoverTrigger asChild>
          <Button size="sm" variant="outline" className={cn(accountIds.length && "border-networth/50 text-networth")}>
            <Landmark /> {accountIds.length ? `${accountIds.length} account${accountIds.length === 1 ? "" : "s"}` : "Accounts"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-2">
          <div className="max-h-72 overflow-y-auto">
            {data.accounts
              .filter((a) => !a.isHidden || accountIds.includes(a.id))
              .map((a) => (
                <label key={a.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                  <Checkbox
                    checked={accountIds.includes(a.id)}
                    onCheckedChange={(v) => set({ accountIds: v ? [...accountIds, a.id] : accountIds.filter((x) => x !== a.id) })}
                  />
                  <span className="min-w-0 flex-1 truncate">{a.name}</span>
                  {a.accessLevel === "viewer" && <Eye className="size-3 text-muted-foreground" />}
                </label>
              ))}
          </div>
          {accountIds.length > 0 && (
            <Button size="xs" variant="ghost" className="mt-1 w-full" onClick={() => set({ accountIds: [] })}>
              Clear
            </Button>
          )}
        </PopoverContent>
      </Popover>
      <CategoryPicker options={data.categoryOptions} value={categoryId ?? undefined} onChange={(id) => set({ categoryId: id })} noneLabel="Uncategorized">
        <Button size="sm" variant="outline" className={cn(categoryId !== undefined && "border-networth/50 text-networth")}>
          <Tags />
          {categoryId === undefined ? "Category" : categoryId === null ? "Uncategorized" : (data.categoryLabels[categoryId] ?? "Category")}
        </Button>
      </CategoryPicker>
      {filtersActive(filters) && (
        <Button size="sm" variant="ghost" onClick={() => onChange(NO_FILTERS)}>
          <X /> Reset
        </Button>
      )}
      {outside.count > 0 && (
        <Button
          size="sm"
          variant="outline"
          className={cn(outside.shown && "border-networth/50 text-networth")}
          onClick={outside.onToggle}
          aria-pressed={outside.shown}
          title="Rows of investment and retirement accounts, of any account set not to count in cash flow, and of accounts in another currency than the household's"
        >
          {outside.shown ? <EyeOff /> : <Eye />}
          <span className="num">
            {outside.shown ? "Hide" : "Show"} {outside.count} not in cash flow
          </span>
        </Button>
      )}
      <span className="num ml-auto text-xs text-muted-foreground">
        {shown} of {total}
      </span>
    </div>
  );
}
