"use client";

import { ChevronRight, Lock } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { formatMonthLabel } from "@/lib/dates";
import type { CustomGroup, CustomRow } from "@/lib/finance/custom-report";
import type { FlowView } from "@/lib/finance/reports";
import { formatBps, formatCents, percentBps } from "@/lib/money";
import { cn } from "@/lib/utils";
import { VIEW_COLOR } from "./report-text";

/**
 * The custom report's rows as bars, one hue (the measure's), longest first (months in order). Clicking a row lists
 * its lines under the report; clicking it again closes the list.
 */
export function CustomResults({
  rows,
  view,
  groupBy,
  total,
  currency,
  drill,
}: {
  rows: CustomRow[];
  view: FlowView;
  groupBy: CustomGroup;
  total: number;
  currency: string;
  drill: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.total)));

  function pick(key: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (drill === key) params.delete("drill");
    else params.set("drill", key);
    startTransition(() => router.push(`${pathname}?${params}`, { scroll: false }));
  }

  return (
    <ul className={cn("grid gap-0.5", pending && "opacity-70")}>
      {rows.map((r) => {
        const label = groupBy === "month" ? formatMonthLabel(r.label, "short") : r.label;
        const open = drill === r.key;
        return (
          <li key={r.key}>
            <button
              type="button"
              onClick={() => pick(r.key)}
              aria-expanded={open}
              className={cn(
                "group grid w-full grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted/60 @2xl:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto]",
                open && "bg-muted",
              )}
            >
              <span className="flex min-w-0 items-center gap-1">
                <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
                <span className="truncate" title={label}>
                  {label}
                </span>
                {!r.drill && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Lines not shown" />}
              </span>
              <span className="relative h-4" aria-hidden>
                <span
                  className="absolute inset-y-0 left-0 rounded-r-[4px]"
                  style={{ width: `${(Math.abs(r.total) / max) * 100}%`, minWidth: r.total ? 2 : 0, background: VIEW_COLOR[view], opacity: r.total < 0 ? 0.4 : 1 }}
                />
              </span>
              <span className="flex items-baseline gap-2 text-right">
                <span className="num hidden w-12 text-xs text-muted-foreground @md:inline">{total > 0 ? formatBps(percentBps(r.total, total)) : ""}</span>
                <span className="num w-24 font-medium">{formatCents(r.total, { currency, hideCents: true })}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
