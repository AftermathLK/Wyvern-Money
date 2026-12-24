"use client";

import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * Shared chart chrome: recessive axes (hairline, muted text, tabular numbers) and a custom
 * tooltip card. Colors come from CSS variables so light/dark switch in one place.
 */

export const AXIS_TICK = { fill: "var(--muted-foreground)", fontSize: 11 } as const;
export const GRID_STROKE = "var(--border)";

// Date labels are pure and live in @/lib/dates so Server Components can use them too.
export { dayLabel, monthTick } from "@/lib/dates";

/** Compact currency for axis ticks: $0 / $950 / $12K / $1.2M. */
export function axisCents(cents: number, currency = "USD"): string {
  const abs = Math.abs(cents);
  if (abs < 100_000) return formatCents(Math.round(cents / 100) * 100, { currency, hideCents: true });
  return formatCents(Math.round(cents / 100) * 100, { currency, compact: true });
}

export function TooltipCard({ title, children, className }: { title?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-40 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg", className)}>
      {title && <div className="mb-1.5 font-medium text-muted-foreground">{title}</div>}
      <div className="grid gap-1">{children}</div>
    </div>
  );
}

export function TooltipRow({
  color,
  label,
  value,
  shape = "dot",
  strong,
}: {
  color?: string;
  label: React.ReactNode;
  value: React.ReactNode;
  shape?: "dot" | "line";
  strong?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        {color &&
          (shape === "line" ? (
            <span className="h-0.5 w-3 rounded-full" style={{ background: color }} />
          ) : (
            <span className="size-2 rounded-full" style={{ background: color }} />
          ))}
        {label}
      </span>
      <span className={cn("num text-foreground", strong && "font-semibold")}>{value}</span>
    </div>
  );
}

export function LegendItem({ color, label, shape = "dot" }: { color: string; label: React.ReactNode; shape?: "dot" | "line" | "square" }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span
        className={cn(shape === "line" ? "h-0.5 w-3 rounded-full" : shape === "square" ? "size-2.5 rounded-[3px]" : "size-2 rounded-full")}
        style={{ background: color }}
      />
      {label}
    </span>
  );
}

export { CATEGORICAL, CATEGORICAL_OTHER } from "./palette";
