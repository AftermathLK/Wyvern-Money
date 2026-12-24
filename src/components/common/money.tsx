import { formatCents, type FormatCentsOptions } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * Money display. Always tabular-nums. `tone`:
 *  - "flow": emerald for inflow (>0), rose for outflow (<0) — transactions.
 *  - "balance": rose only for negative (liabilities), neutral otherwise — balances.
 *  - "networth": violet/indigo emphasis.
 *  - "plain": no color.
 */
export function Money({
  cents,
  currency = "USD",
  tone = "plain",
  signDisplay,
  compact,
  hideCents,
  className,
}: {
  cents: number;
  currency?: string;
  tone?: "flow" | "balance" | "networth" | "plain";
  signDisplay?: FormatCentsOptions["signDisplay"];
  compact?: boolean;
  hideCents?: boolean;
  className?: string;
}) {
  const color =
    tone === "flow"
      ? cents > 0
        ? "text-inflow"
        : cents < 0
          ? "text-outflow"
          : "text-muted-foreground"
      : tone === "balance"
        ? cents < 0
          ? "text-outflow"
          : ""
        : tone === "networth"
          ? "text-networth"
          : "";
  return (
    <span className={cn("num whitespace-nowrap", color, className)}>
      {formatCents(cents, {
        currency,
        signDisplay: signDisplay ?? (tone === "flow" ? "exceptZero" : "auto"),
        compact,
        hideCents,
      })}
    </span>
  );
}
