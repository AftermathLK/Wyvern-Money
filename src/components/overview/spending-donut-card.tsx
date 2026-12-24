"use client";

import Link from "next/link";
import { useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { CATEGORICAL, CATEGORICAL_OTHER, TooltipCard, TooltipRow, monthTick } from "@/components/charts/chart-kit";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { SpendingSlice } from "@/lib/data/overview";
import { formatBps, formatCents, percentBps } from "@/lib/money";
import { cn } from "@/lib/utils";

export function SpendingDonutCard({
  total,
  givenBack,
  slices,
  month,
  currency,
}: {
  total: number;
  /** What categories got back beyond their spending (0 or less): in the total, not in a slice. */
  givenBack: number;
  slices: SpendingSlice[];
  month: string;
  currency: string;
}) {
  const [hover, setHover] = useState<string | null>(null);
  // Fixed color order follows rank among named categories; "Other"/"Uncategorized" stay neutral.
  let named = 0;
  const drawn = total - givenBack;
  const colored = slices.map((s) => {
    const color = s.key === "other" || s.uncategorized ? CATEGORICAL_OTHER : CATEGORICAL[named++ % CATEGORICAL.length];
    return { ...s, color };
  });

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Spending by category</CardTitle>
        <CardDescription>{monthTick(month, true)} · bills and everyday spending</CardDescription>
        <CardAction>
          <Button asChild size="sm" variant="ghost">
            <Link href="/reports/categories">Reports →</Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="@container">
        {total <= 0 ? (
          <div className="grid h-52 place-items-center rounded-lg border border-dashed border-hairline text-sm text-muted-foreground">
            No spending this month yet.
          </div>
        ) : (
          <div className="grid items-center gap-4 @md:grid-cols-[176px_minmax(0,1fr)]">
            <div className="relative mx-auto size-44" role="img" aria-label="Spending by category">
              <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 176, height: 176 }}>
                <PieChart>
                  <Pie
                    data={colored}
                    dataKey="cents"
                    nameKey="label"
                    innerRadius="68%"
                    outerRadius="100%"
                    startAngle={90}
                    endAngle={-270}
                    stroke="var(--card)"
                    strokeWidth={2}
                    cornerRadius={3}
                    isAnimationActive={false}
                    onMouseLeave={() => setHover(null)}
                  >
                    {colored.map((s) => (
                      <Cell
                        key={s.key}
                        fill={s.color}
                        opacity={hover && hover !== s.key ? 0.35 : 1}
                        onMouseEnter={() => setHover(s.key)}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    content={({ active, payload }) => {
                      const s = payload?.[0]?.payload as (SpendingSlice & { color: string }) | undefined;
                      if (!active || !s) return null;
                      return (
                        <TooltipCard>
                          <TooltipRow color={s.color} label={s.label} value={formatCents(s.cents, { currency })} strong />
                          <TooltipRow label="Share" value={formatBps(percentBps(s.cents, drawn))} />
                        </TooltipCard>
                      );
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
                <span className="text-xs text-muted-foreground">Spent</span>
                <Money cents={total} currency={currency} hideCents className="text-lg font-semibold" />
              </div>
            </div>
            <ul className="grid gap-1 text-sm">
              {colored.map((s) => (
                <li
                  key={s.key}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2 py-1 transition-colors",
                    hover === s.key && "bg-muted",
                  )}
                  onMouseEnter={() => setHover(s.key)}
                  onMouseLeave={() => setHover(null)}
                >
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{s.label}</span>
                  <Money cents={s.cents} currency={currency} hideCents className="text-sm" />
                  <span className="num w-12 text-right text-xs text-muted-foreground">{formatBps(percentBps(s.cents, drawn), { digits: 0 })}</span>
                </li>
              ))}
              {givenBack < 0 && (
                <li className="flex items-center gap-2 px-2 py-1 text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">Refunds above spending</span>
                  <Money cents={givenBack} currency={currency} hideCents className="text-sm" />
                  <span className="w-12" />
                </li>
              )}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
