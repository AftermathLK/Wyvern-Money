"use client";

import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, LegendItem, TooltipCard, TooltipRow, axisCents, monthTick } from "@/components/charts/chart-kit";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { CashFlowMonth } from "@/lib/data/overview";
import { formatBps, formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

function CashFlowTooltip({ m, currency }: { m: CashFlowMonth; currency: string }) {
  return (
    <TooltipCard title={monthTick(m.month, true)}>
      <TooltipRow color="var(--inflow)" label="Income" value={formatCents(m.incomeCents, { currency })} />
      <TooltipRow color="var(--outflow)" label="Expenses" value={formatCents(m.expenseCents, { currency })} />
      {m.savingsCents !== 0 && <TooltipRow label="Set aside to savings" value={formatCents(m.savingsCents, { currency })} />}
      <TooltipRow
        color="var(--networth)"
        label="Savings rate"
        shape="line"
        value={m.savingsRateBps === null ? "—" : formatBps(m.savingsRateBps)}
        strong
      />
    </TooltipCard>
  );
}

export function CashFlowCard({ months, selected, currency }: { months: CashFlowMonth[]; selected: string; currency: string }) {
  const current = months.find((m) => m.month === selected) ?? months[months.length - 1];
  const net = current ? current.incomeCents - current.expenseCents : 0;
  const rates = months.map((m) => ({ month: m.month, rate: m.savingsRateBps }));
  const hasData = months.some((m) => m.incomeCents || m.expenseCents);

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Monthly cash flow</CardTitle>
        <CardDescription>Income vs. expenses, transfers excluded</CardDescription>
        <CardAction>
          <Button asChild size="sm" variant="ghost">
            <Link href="/reports">Reports →</Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-4">
        {current && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <div className="text-xs text-muted-foreground">Income · {monthTick(current.month)}</div>
              <Money cents={current.incomeCents} currency={currency} hideCents className="text-lg font-semibold text-inflow" />
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Expenses</div>
              <Money cents={current.expenseCents} currency={currency} hideCents className="text-lg font-semibold text-outflow" />
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Net</div>
              <Money cents={net} currency={currency} hideCents tone="flow" className="text-lg font-semibold" />
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Savings rate</div>
              <span
                className={cn(
                  "num text-lg font-semibold",
                  current.savingsRateBps !== null && current.savingsRateBps < 0 && "text-outflow",
                )}
              >
                {current.savingsRateBps === null ? "—" : formatBps(current.savingsRateBps)}
              </span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-4">
          <LegendItem color="var(--inflow)" label="Income" shape="square" />
          <LegendItem color="var(--outflow)" label="Expenses" shape="square" />
        </div>

        {!hasData ? (
          <div className="grid h-56 place-items-center rounded-lg border border-dashed border-hairline text-sm text-muted-foreground">
            No income or spending in the last 12 months.
          </div>
        ) : (
          <>
            <div className="h-56 w-full" role="img" aria-label="Income and expenses by month, last 12 months">
              <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 224 }}>
                <BarChart data={months} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="22%">
                  <CartesianGrid vertical={false} stroke={GRID_STROKE} />
                  <XAxis dataKey="month" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(m: string) => monthTick(m)} />
                  <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} tickCount={4} tickFormatter={(v: number) => axisCents(v, currency)} />
                  <Tooltip
                    cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                    content={({ active, payload }) => {
                      const m = payload?.[0]?.payload as CashFlowMonth | undefined;
                      return active && m ? <CashFlowTooltip m={m} currency={currency} /> : null;
                    }}
                  />
                  <Bar dataKey="incomeCents" fill="var(--inflow)" radius={[4, 4, 0, 0]} maxBarSize={20} isAnimationActive={false} />
                  <Bar dataKey="expenseCents" fill="var(--outflow)" radius={[4, 4, 0, 0]} maxBarSize={20} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <LegendItem color="var(--networth)" label="Savings rate" shape="line" />
              </div>
              <div className="h-24 w-full" role="img" aria-label="Savings rate by month">
                <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 96 }}>
                  <LineChart data={rates} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid vertical={false} stroke={GRID_STROKE} />
                    {/* band scale centers each point over its month's bar pair above */}
                    <XAxis dataKey="month" hide scale="band" />
                    <YAxis
                      tick={AXIS_TICK}
                      tickLine={false}
                      axisLine={false}
                      width={64}
                      tickCount={3}
                      tickFormatter={(v: number) => formatBps(Math.round(v), { digits: 0 })}
                    />
                    <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.4} />
                    <Tooltip
                      cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
                      content={({ active, payload }) => {
                        const r = payload?.[0]?.payload as { month: string } | undefined;
                        const m = r && months.find((x) => x.month === r.month);
                        return active && m ? <CashFlowTooltip m={m} currency={currency} /> : null;
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="rate"
                      stroke="var(--networth)"
                      strokeWidth={2}
                      dot={{ r: 3, strokeWidth: 2, stroke: "var(--card)", fill: "var(--networth)" }}
                      activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                      connectNulls
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
