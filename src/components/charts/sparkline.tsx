import { cn } from "@/lib/utils";

/**
 * A tiny trend line for a table cell: oldest point on the left, scaled to its own min and max, drawn in
 * the current text color. Decorative next to a figure that says the same thing (`label` names it).
 */
export function Sparkline({ points, label, className }: { points: number[]; label: string; className?: string }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const d = points
    .map((p, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * 100).toFixed(2)} ${(22 - ((p - min) / span) * 20).toFixed(2)}`)
    .join(" ");
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" className={cn("h-6 w-16 overflow-visible", className)} role="img" aria-label={label}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
