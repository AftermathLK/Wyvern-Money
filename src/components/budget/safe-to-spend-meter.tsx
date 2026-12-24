import { AlertTriangle, CheckCircle2, Gauge, OctagonAlert } from "lucide-react";
import { Money } from "@/components/common/money";
import type { SafeToSpend } from "@/lib/finance/budget";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

type Status = "on_pace" | "fast" | "over" | "no_income";

function statusOf(s: SafeToSpend, paceBps: number | null): Status {
  if (s.poolCents <= 0 && s.incomeCents <= 0) return "no_income";
  if (s.safeToSpendCents < 0) return "over";
  if (paceBps !== null && s.poolCents > 0) {
    const usedBps = Math.round((s.variableSpentCents * 10000) / s.poolCents);
    if (usedBps > paceBps + 500) return "fast";
  }
  return "on_pace";
}

const STATUS = {
  on_pace: { label: "On pace", icon: CheckCircle2, className: "text-inflow" },
  fast: { label: "Spending faster than the month", icon: AlertTriangle, className: "text-warning" },
  over: { label: "Over the plan", icon: OctagonAlert, className: "text-outflow" },
  no_income: { label: "No income budgeted or received", icon: Gauge, className: "text-muted-foreground" },
} as const;

/**
 * Safe-to-Spend = Income − Fixed Bills − Savings Goals − Variable Spent. The meter's track is what
 * the month leaves for everyday spending; the fill is what's spent so far; the tick is today's pace.
 */
export function SafeToSpendMeter({
  data,
  paceBps,
  currency,
  compact = false,
}: {
  data: SafeToSpend;
  /** Day-of-month pace (current month only). */
  paceBps: number | null;
  currency: string;
  compact?: boolean;
}) {
  const status = statusOf(data, paceBps);
  const S = STATUS[status];
  const pool = Math.max(0, data.poolCents);
  const fillBps = pool > 0 ? Math.min(10000, Math.round((data.variableSpentCents * 10000) / pool)) : data.variableSpentCents > 0 ? 10000 : 0;
  const fillColor = status === "over" ? "bg-outflow" : status === "fast" ? "bg-warning" : "bg-networth";

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <div className="text-xs text-muted-foreground">{data.safeToSpendCents < 0 ? "Over plan by" : "Safe to spend"}</div>
          <Money
            cents={Math.abs(data.safeToSpendCents)}
            currency={currency}
            className={cn("font-semibold tracking-tight", compact ? "text-2xl" : "text-3xl", data.safeToSpendCents < 0 && "text-outflow")}
          />
        </div>
        {data.perDayCents !== null && data.daysLeft > 0 && data.safeToSpendCents > 0 && (
          <div className="text-right text-sm">
            <Money cents={data.perDayCents} currency={currency} className="font-medium" />
            <span className="text-muted-foreground"> / day · {data.daysLeft} day{data.daysLeft === 1 ? "" : "s"} left</span>
          </div>
        )}
      </div>

      <div
        className="relative h-2.5 w-full rounded-full bg-networth-muted"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={pool / 100}
        aria-valuenow={data.variableSpentCents / 100}
        aria-label={`Everyday spending: ${formatCents(data.variableSpentCents, { currency })} of ${formatCents(pool, { currency })}`}
      >
        <div className={cn("h-full rounded-full transition-[width]", fillColor)} style={{ width: `${fillBps / 100}%` }} />
        {paceBps !== null && paceBps > 0 && paceBps < 10000 && (
          <div
            className="absolute -top-1 h-[18px] w-0.5 rounded-full bg-foreground/70"
            style={{ left: `calc(${paceBps / 100}% - 1px)` }}
            title="Today"
            aria-hidden
          />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 text-xs">
        <span className={cn("inline-flex items-center gap-1 font-medium", S.className)}>
          <S.icon className="size-3.5" aria-hidden /> {S.label}
        </span>
        <span className="num text-muted-foreground">
          {formatCents(data.variableSpentCents, { currency, hideCents: true })} of {formatCents(pool, { currency, hideCents: true })} spent
        </span>
      </div>

      {!compact && (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-hairline pt-3 text-sm">
          <dt className="text-muted-foreground">Income</dt>
          <dd className="text-right">
            <Money cents={data.incomeCents} currency={currency} />
          </dd>
          <dt className="text-muted-foreground">− Fixed bills</dt>
          <dd className="text-right">
            <Money cents={data.fixedCents} currency={currency} />
          </dd>
          <dt className="text-muted-foreground">− Savings goals</dt>
          <dd className="text-right">
            <Money cents={data.savingsCents} currency={currency} />
          </dd>
          <dt className="text-muted-foreground">− Everyday spent so far</dt>
          <dd className="text-right">
            <Money cents={data.variableSpentCents} currency={currency} />
          </dd>
          <dt className="font-medium">= Safe to spend</dt>
          <dd className="text-right font-medium">
            <Money cents={data.safeToSpendCents} currency={currency} tone="balance" />
          </dd>
        </dl>
      )}
    </div>
  );
}
