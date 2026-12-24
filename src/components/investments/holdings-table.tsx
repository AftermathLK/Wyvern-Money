"use client";

import { ArrowUpDown, ChevronRight, DollarSign, MoreHorizontal, Plus, Trash2, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Sparkline } from "@/components/charts/sparkline";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { HoldingRowView, PositionView } from "@/lib/data/investments";
import type { PerformanceView, PriceTrend } from "@/lib/data/performance";
import { formatRelativeTime } from "@/lib/dates";
import { formatQuantity, formatUnitPrice, type Lot } from "@/lib/finance/investments";
import { PERFORMANCE_PERIOD_LABELS } from "@/lib/finance/performance";
import { formatBps, quantityTimesPriceToCents, sumCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/lib/dates";
import { assetClassColor } from "./allocation-cards";

type SortKey = "value" | "gain" | "day" | "name" | "trend";

export interface HoldingActions {
  busy: string | null;
  onAddLot: (row: HoldingRowView, p: PositionView) => void;
  onSetPrice: (row: HoldingRowView, p: PositionView) => void;
  onRemoveHolding: (row: HoldingRowView, p: PositionView) => void;
  onDeleteLot: (row: HoldingRowView, p: PositionView, lot: Lot) => void;
}

/** Signed percentage with gain/loss color; the sign keeps it readable without color. */
function Pct({ bps, digits = 1, className }: { bps: number | null; digits?: number; className?: string }) {
  if (bps === null) return <span className={cn("text-xs text-muted-foreground", className)}>—</span>;
  return (
    <span className={cn("num text-xs", bps > 0 ? "text-inflow" : bps < 0 ? "text-outflow" : "text-muted-foreground", className)}>
      {formatBps(bps, { signDisplay: "exceptZero", digits })}
    </span>
  );
}

const COL = {
  qty: "hidden @3xl:table-cell",
  price: "hidden @2xl:table-cell",
  day: "hidden @5xl:table-cell",
  gain: "hidden @2xl:table-cell",
  trend: "hidden @4xl:table-cell",
  weight: "hidden @5xl:table-cell",
};

function TrendCell({ trend, period, currency }: { trend: PriceTrend | undefined; period: string; currency: string }) {
  if (!trend) return <span className="text-xs text-muted-foreground">No history</span>;
  const tone = trend.changeBps === null || trend.changeBps === 0 ? "text-muted-foreground" : trend.changeBps > 0 ? "text-inflow" : "text-outflow";
  return (
    <div
      className="flex items-center justify-end gap-2"
      title={`${formatUnitPrice(trend.firstPrice, currency)} on ${dayLabel(trend.firstDate, true)} → ${formatUnitPrice(trend.lastPrice, currency)} on ${dayLabel(trend.lastDate, true)}`}
    >
      <Sparkline points={trend.points} label={`Price over ${period}`} className={tone} />
      <Pct bps={trend.changeBps} className="w-12 text-right" />
    </div>
  );
}

function SortHead({
  label,
  k,
  sort,
  onSort,
  className,
  align = "right",
}: {
  label: string;
  k: SortKey;
  sort: { key: SortKey; desc: boolean };
  onSort: (k: SortKey) => void;
  className?: string;
  align?: "left" | "right";
}) {
  return (
    <TableHead className={cn("text-xs", align === "right" && "text-right", className)} aria-sort={sort.key === k ? (sort.desc ? "descending" : "ascending") : undefined}>
      <button
        type="button"
        onClick={() => onSort(k)}
        className={cn("inline-flex items-center gap-1 hover:text-foreground", align === "right" && "flex-row-reverse")}
      >
        {label}
        <ArrowUpDown className={cn("size-3", sort.key === k ? "opacity-100" : "opacity-30")} />
      </button>
    </TableHead>
  );
}

export function HoldingsTable({
  rows,
  performance,
  currency,
  filter,
  onClearFilter,
  actions,
}: {
  rows: HoldingRowView[];
  performance: PerformanceView;
  currency: string;
  filter: string | null;
  onClearFilter: () => void;
  actions: HoldingActions;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "value", desc: true });
  // Full-width rows must span only the *visible* columns: container queries hide some, and a
  // colSpan over hidden columns makes the browser invent empty ones that squeeze the rest.
  const headRow = useRef<HTMLTableRowElement>(null);
  const [span, setSpan] = useState(9);
  const trends = performance.trends;
  const period = PERFORMANCE_PERIOD_LABELS[performance.period];
  useEffect(() => {
    const row = headRow.current;
    if (!row) return;
    const measure = () => setSpan(Math.max(1, [...row.cells].filter((c) => getComputedStyle(c).display !== "none").length));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, []);

  const visible = useMemo(() => {
    const list = filter ? rows.filter((r) => r.assetClass === filter) : rows;
    const val = (r: HoldingRowView): number =>
      sort.key === "value"
        ? r.valueCents
        : sort.key === "gain"
          ? (r.gainCents ?? Number.NEGATIVE_INFINITY)
          : sort.key === "trend"
            ? (trends[r.key]?.changeBps ?? Number.NEGATIVE_INFINITY)
            : (r.dayChangeCents ?? Number.NEGATIVE_INFINITY);
    return [...list].sort((a, b) => {
      if (sort.key === "name") {
        const c = (a.ticker ?? a.name).localeCompare(b.ticker ?? b.name);
        return sort.desc ? -c : c;
      }
      const c = val(a) - val(b);
      return sort.desc ? -c : c;
    });
  }, [rows, filter, sort, trends]);

  const totals = useMemo(() => {
    const withGain = visible.filter((r) => r.gainCents !== null);
    const withDay = visible.filter((r) => r.dayChangeCents !== null);
    return {
      value: sumCents(visible.map((r) => r.valueCents)),
      gain: withGain.length ? sumCents(withGain.map((r) => r.gainCents!)) : null,
      day: withDay.length ? sumCents(withDay.map((r) => r.dayChangeCents!)) : null,
      weight: visible.reduce((a, r) => a + r.weightBps, 0),
    };
  }, [visible]);

  function onSort(k: SortKey) {
    setSort((s) => (s.key === k ? { key: k, desc: !s.desc } : { key: k, desc: k !== "name" }));
  }
  function toggle(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <h2 className="text-base font-semibold">Holdings</h2>
        <span className="num text-sm text-muted-foreground">{visible.length}</span>
        {filter && (
          <Button size="xs" variant="secondary" onClick={onClearFilter} className="ml-1">
            <span className="size-2 rounded-[3px]" style={{ background: assetClassColor(filter) }} aria-hidden />
            {filter}
            <X aria-label="Clear filter" />
          </Button>
        )}
        <span className="ml-auto hidden text-xs text-muted-foreground @2xl:inline">Select a row to see accounts and tax lots</span>
      </div>
      <Table className="table-fixed">
        <colgroup>
          <col className="w-9" />
          <col />
          <col className="hidden w-28 @3xl:table-column" />
          <col className="hidden w-28 @2xl:table-column" />
          <col className="w-28 @2xl:w-32" />
          <col className="hidden w-32 @5xl:table-column" />
          <col className="hidden w-36 @2xl:table-column" />
          <col className="hidden w-32 @4xl:table-column" />
          <col className="hidden w-20 @5xl:table-column" />
        </colgroup>
        <TableHeader>
          <TableRow ref={headRow} className="hover:bg-transparent">
            <TableHead />
            <SortHead label="Security" k="name" sort={sort} onSort={onSort} align="left" />
            <TableHead className={cn("text-right text-xs", COL.qty)}>Quantity</TableHead>
            <TableHead className={cn("text-right text-xs", COL.price)}>Price</TableHead>
            <SortHead label="Value" k="value" sort={sort} onSort={onSort} />
            <SortHead label="Day change" k="day" sort={sort} onSort={onSort} className={COL.day} />
            <SortHead label="Unrealized" k="gain" sort={sort} onSort={onSort} className={COL.gain} />
            <SortHead label={`${period.short} price`} k="trend" sort={sort} onSort={onSort} className={COL.trend} />
            <TableHead className={cn("pr-4 text-right text-xs", COL.weight)}>Weight</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.length === 0 ? (
            <TableRow>
              <TableCell colSpan={span} className="py-10 text-center text-sm text-muted-foreground">
                No holdings{filter ? ` in ${filter}` : ""}.
              </TableCell>
            </TableRow>
          ) : (
            visible.map((r) => {
              const open = expanded.has(r.key);
              const panelId = `holding-${r.key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
              return (
                <Fragment key={r.key}>
                  <TableRow className={cn("cursor-pointer", open && "border-b-0 bg-muted/40")} onClick={() => toggle(r.key)}>
                    <TableCell className="pl-3">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={panelId}
                        aria-label={`${open ? "Hide" : "Show"} accounts for ${r.ticker ?? r.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggle(r.key);
                        }}
                        className="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
                      </button>
                    </TableCell>
                    <TableCell className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="size-2 shrink-0 rounded-[3px]" style={{ background: assetClassColor(r.assetClass) }} title={r.assetClass} aria-hidden />
                        <span className="font-medium">{r.ticker ?? "—"}</span>
                        {r.positions.length > 1 && (
                          <span className="num shrink-0 rounded-full border border-hairline px-1.5 text-[10px] text-muted-foreground">
                            {r.positions.length} accounts
                          </span>
                        )}
                      </div>
                      <div className="truncate pl-4 text-xs text-muted-foreground" title={r.name}>
                        {r.name}
                        <span className="num @3xl:hidden"> · {formatQuantity(r.quantity)}</span>
                        <span className="num @2xl:hidden"> @ {formatUnitPrice(r.price, currency)}</span>
                      </div>
                    </TableCell>
                    <TableCell className={cn("num text-right", COL.qty)}>{formatQuantity(r.quantity)}</TableCell>
                    <TableCell className={cn("text-right", COL.price)}>
                      <div className="num">{formatUnitPrice(r.price, currency)}</div>
                      <Pct bps={r.dayChangeBps} digits={2} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Money cents={r.valueCents} currency={currency} className="font-medium" />
                      <div className="@2xl:hidden">
                        <Pct bps={r.gainBps} />
                      </div>
                    </TableCell>
                    <TableCell className={cn("text-right", COL.day)}>
                      {r.dayChangeCents === null ? <span className="text-muted-foreground">—</span> : <Money cents={r.dayChangeCents} currency={currency} tone="flow" />}
                    </TableCell>
                    <TableCell className={cn("text-right", COL.gain)}>
                      {r.gainCents === null ? (
                        <span className="text-xs text-muted-foreground">No cost basis</span>
                      ) : (
                        <>
                          <Money cents={r.gainCents} currency={currency} tone="flow" />
                          <div>
                            <Pct bps={r.gainBps} />
                          </div>
                        </>
                      )}
                    </TableCell>
                    <TableCell className={cn("text-right", COL.trend)}>
                      <TrendCell trend={trends[r.key]} period={period.long} currency={currency} />
                    </TableCell>
                    <TableCell className={cn("num pr-4 text-right text-muted-foreground", COL.weight)}>{formatBps(r.weightBps)}</TableCell>
                  </TableRow>
                  {open && (
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableCell colSpan={span} className="p-0 whitespace-normal" id={panelId}>
                        <div className="divide-y divide-hairline border-t border-hairline">
                          <PriceSummary
                            trend={trends[r.key]}
                            growthCents={performance.growthBySecurity[r.key] ?? null}
                            period={period.long}
                            currency={currency}
                          />
                          {r.positions.map((p) => (
                            <PositionBlock key={p.holdingId} row={r} p={p} currency={currency} actions={actions} />
                          ))}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })
          )}
        </TableBody>
        {visible.length > 1 && (
          <TableFooter className="bg-transparent">
            <TableRow className="hover:bg-transparent">
              <TableCell />
              <TableCell className="text-sm font-medium">{filter ? `${filter} total` : "Total"}</TableCell>
              <TableCell className={COL.qty} />
              <TableCell className={COL.price} />
              <TableCell className="text-right">
                <Money cents={totals.value} currency={currency} className="font-semibold" />
              </TableCell>
              <TableCell className={cn("text-right", COL.day)}>
                {totals.day !== null && <Money cents={totals.day} currency={currency} tone="flow" />}
              </TableCell>
              <TableCell className={cn("text-right", COL.gain)}>
                {totals.gain !== null && <Money cents={totals.gain} currency={currency} tone="flow" />}
              </TableCell>
              <TableCell className={COL.trend} />
              <TableCell className={cn("num pr-4 text-right text-muted-foreground", COL.weight)}>{formatBps(totals.weight)}</TableCell>
            </TableRow>
          </TableFooter>
        )}
      </Table>
    </div>
  );
}

/** The holding's price over the period, and what its price moves earned on the shares held. */
function PriceSummary({
  trend,
  growthCents,
  period,
  currency,
}: {
  trend: PriceTrend | undefined;
  growthCents: number | null;
  period: string;
  currency: string;
}) {
  if (!trend && growthCents === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-xs text-muted-foreground @2xl:pr-4 @2xl:pl-12">
      {trend && (
        <span className="flex items-center gap-2">
          <Sparkline points={trend.points} label={`Price over ${period}`} className="w-24 text-foreground" />
          <span>
            <span className="num text-foreground">
              {formatUnitPrice(trend.firstPrice, currency)} → {formatUnitPrice(trend.lastPrice, currency)}
            </span>{" "}
            <Pct bps={trend.changeBps} /> since {dayLabel(trend.firstDate, true)}
            {trend.source === "recorded" && " · prices recorded here"}
          </span>
        </span>
      )}
      {growthCents !== null && (
        <span>
          Price moves on the shares held: <Money cents={growthCents} currency={currency} tone="flow" className="text-xs" />
        </span>
      )}
    </div>
  );
}

const SOURCE_LABEL: Record<PositionView["priceSource"], string> = {
  quote: "Market quote",
  institution: "Institution price",
  manual: "Hand-entered price",
  cost: "No quote yet · purchase price",
};

function PositionBlock({ row, p, currency, actions }: { row: HoldingRowView; p: PositionView; currency: string; actions: HoldingActions }) {
  const gain = p.costBasisCents === null ? null : p.valueCents - p.costBasisCents;
  const busy = actions.busy === p.holdingId;
  return (
    <div className="@container/pos px-3 py-3 @2xl:pr-4 @2xl:pl-12">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
            <span className="truncate">{p.accountName}</span>
            {busy && <Spinner className="size-3" />}
          </div>
          <div className="text-xs text-muted-foreground" suppressHydrationWarning>
            <span className="num">
              {formatQuantity(p.quantity)} × {formatUnitPrice(p.price, currency)}
            </span>{" "}
            · {SOURCE_LABEL[p.priceSource]}
            {p.priceAsOf && ` · ${formatRelativeTime(p.priceAsOf)}`}
          </div>
        </div>
        <div className="text-right">
          <Money cents={p.valueCents} currency={currency} className="text-sm" />
          <div className="text-xs">
            {gain === null ? (
              <span className="text-muted-foreground">No cost basis</span>
            ) : (
              <Money cents={gain} currency={currency} tone="flow" className="text-xs" />
            )}
          </div>
        </div>
        {p.editable ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${row.ticker ?? row.name} in ${p.accountName}`} disabled={busy}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => actions.onAddLot(row, p)}>
                <Plus /> Add a lot
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => actions.onSetPrice(row, p)}>
                <DollarSign /> {p.priceOverride ? "Edit price" : "Set price by hand"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => actions.onRemoveHolding(row, p)}>
                <Trash2 /> Remove holding
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="w-8" aria-hidden />
        )}
      </div>

      {p.lots.length > 0 && (
        <table className="mt-2 w-full table-fixed text-xs">
          <caption className="sr-only">Tax lots of {row.ticker ?? row.name} in {p.accountName}</caption>
          <thead className="text-muted-foreground">
            <tr className="border-b border-hairline">
              <th className="py-1 text-left font-normal">Purchased</th>
              <th className="py-1 text-right font-normal">Shares</th>
              <th className="hidden py-1 text-right font-normal @md/pos:table-cell">Cost / share</th>
              <th className="hidden py-1 text-right font-normal @md/pos:table-cell">Cost basis</th>
              <th className="py-1 text-right font-normal">Gain</th>
              <th className="w-9 py-1" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {[...p.lots]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((lot) => {
                const cost = quantityTimesPriceToCents(lot.quantity, lot.costPerShare);
                const lotGain = quantityTimesPriceToCents(lot.quantity, p.price) - cost;
                return (
                  <tr key={lot.id} className="border-b border-hairline last:border-0">
                    <td className="num py-1">{dayLabel(lot.date, true)}</td>
                    <td className="num py-1 text-right">{formatQuantity(lot.quantity)}</td>
                    <td className="num hidden py-1 text-right @md/pos:table-cell">{formatUnitPrice(lot.costPerShare, currency)}</td>
                    <td className="hidden py-1 text-right @md/pos:table-cell">
                      <Money cents={cost} currency={currency} className="text-xs" />
                    </td>
                    <td className="py-1 text-right">
                      <Money cents={lotGain} currency={currency} tone="flow" className="text-xs" />
                    </td>
                    <td className="py-0.5 text-right">
                      {p.editable && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`Delete lot bought ${dayLabel(lot.date, true)}`}
                          disabled={busy}
                          onClick={() => actions.onDeleteLot(row, p, lot)}
                        >
                          <Trash2 />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      )}
    </div>
  );
}
