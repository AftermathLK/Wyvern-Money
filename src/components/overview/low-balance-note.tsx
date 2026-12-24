import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { LowBalanceAhead } from "@/lib/data/forecast";
import { dayLabel } from "@/lib/dates";
import { LOW_BALANCE_VIEW } from "@/lib/finance/forecast";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/** One line above Overview when an account is forecast to drop below the person's alert line soon. */
export function LowBalanceNote({ ahead, thresholdCents }: { ahead: LowBalanceAhead[]; thresholdCents: number }) {
  if (!ahead.length) return null;
  const [first] = ahead;
  const overdraft = ahead.some((a) => a.warning.overdraft);
  const what = (a: LowBalanceAhead) =>
    a.warning.balanceCents < 0
      ? `${a.name} may be overdrawn by ${dayLabel(a.warning.date)}`
      : `${a.name} may drop below ${formatCents(thresholdCents, { currency: a.currency, hideCents: true })} by ${dayLabel(a.warning.date)}`;
  return (
    <Link
      href={`/recurring/forecast?account=${first.accountId}&${LOW_BALANCE_VIEW}`}
      className={cn(
        "mb-4 flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
        overdraft ? "border-outflow/30 bg-outflow-muted hover:border-outflow/50" : "border-warning/30 bg-warning-muted hover:border-warning/50",
      )}
    >
      <TriangleAlert className={cn("size-4 shrink-0", overdraft ? "text-outflow" : "text-warning")} aria-hidden />
      <span className="min-w-0 flex-1">
        {what(first)}
        {ahead.length > 1 && ` (and ${ahead.length - 1} more account${ahead.length === 2 ? "" : "s"})`}.
      </span>
      <span className="flex shrink-0 items-center text-muted-foreground">
        Forecast <ChevronRight className="size-4" aria-hidden />
      </span>
    </Link>
  );
}
