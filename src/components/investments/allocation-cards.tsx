"use client";

import { Landmark } from "lucide-react";
import { useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { CATEGORICAL, CATEGORICAL_OTHER, TooltipCard, TooltipRow } from "@/components/charts/chart-kit";
import { Money } from "@/components/common/money";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { AllocationSlice, InvestmentAccountView } from "@/lib/data/investments";
import type { PerformanceView } from "@/lib/data/performance";
import { ASSET_CLASSES, type AssetClass } from "@/lib/finance/investments";
import { PERFORMANCE_PERIOD_LABELS } from "@/lib/finance/performance";
import { formatBps, formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/** Color follows the asset class (fixed order), never its rank, so filtering never repaints. */
export function assetClassColor(label: string): string {
  const i = ASSET_CLASSES.indexOf(label as AssetClass);
  return i >= 0 && i < CATEGORICAL.length ? CATEGORICAL[i] : CATEGORICAL_OTHER;
}

export function AssetClassCard({
  slices,
  total,
  currency,
  selected,
  onSelect,
}: {
  slices: AllocationSlice[];
  total: number;
  currency: string;
  selected: string | null;
  onSelect: (label: string | null) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const data = slices.filter((s) => s.valueCents > 0).map((s) => ({ ...s, color: assetClassColor(s.label) }));
  const focus = hover ?? selected;

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Asset allocation</CardTitle>
        <CardDescription>By asset class · select one to filter holdings</CardDescription>
      </CardHeader>
      <CardContent className="@container">
        {total <= 0 || !data.length ? (
          <div className="grid h-44 place-items-center rounded-lg border border-dashed border-hairline text-sm text-muted-foreground">
            No holdings in this scope.
          </div>
        ) : (
          <div className="grid items-center gap-4 @md:grid-cols-[160px_minmax(0,1fr)]">
            <div className="relative mx-auto size-40" role="img" aria-label="Asset allocation by class">
              <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 160, height: 160 }}>
                <PieChart>
                  <Pie
                    data={data}
                    dataKey="valueCents"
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
                    {data.map((s) => (
                      <Cell
                        key={s.label}
                        fill={s.color}
                        opacity={focus && focus !== s.label ? 0.35 : 1}
                        className="cursor-pointer"
                        onMouseEnter={() => setHover(s.label)}
                        onClick={() => onSelect(selected === s.label ? null : s.label)}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    content={({ active, payload }) => {
                      const s = payload?.[0]?.payload as (AllocationSlice & { color: string }) | undefined;
                      if (!active || !s) return null;
                      return (
                        <TooltipCard>
                          <TooltipRow color={s.color} label={s.label} value={formatCents(s.valueCents, { currency })} strong />
                          <TooltipRow label="Share" value={formatBps(s.weightBps)} />
                        </TooltipCard>
                      );
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
                <span className="text-xs text-muted-foreground">Invested</span>
                <Money cents={total} currency={currency} compact className="text-lg font-semibold" />
              </div>
            </div>
            <ul className="grid gap-0.5 text-sm">
              {data.map((s) => (
                <li key={s.label}>
                  <button
                    type="button"
                    aria-pressed={selected === s.label}
                    onClick={() => onSelect(selected === s.label ? null : s.label)}
                    onMouseEnter={() => setHover(s.label)}
                    onMouseLeave={() => setHover(null)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted",
                      selected === s.label && "bg-muted ring-1 ring-border",
                    )}
                  >
                    <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{s.label}</span>
                    <Money cents={s.valueCents} currency={currency} hideCents className="text-sm" />
                    <span className="num w-12 text-right text-xs text-muted-foreground">{formatBps(s.weightBps, { digits: 1 })}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const MAX_SECTORS = 7;

/** Ranked single-hue bars: magnitude, so one color; values printed beside every bar. */
export function SectorCard({ slices, currency }: { slices: AllocationSlice[]; currency: string }) {
  const positive = slices.filter((s) => s.valueCents > 0);
  const shown = positive.slice(0, MAX_SECTORS);
  const rest = positive.slice(MAX_SECTORS);
  if (rest.length) {
    shown.push({
      label: `${rest.length} more`,
      valueCents: rest.reduce((a, s) => a + s.valueCents, 0),
      weightBps: rest.reduce((a, s) => a + s.weightBps, 0),
    });
  }
  const max = Math.max(1, ...shown.map((s) => s.weightBps));

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Sectors &amp; fund categories</CardTitle>
        <CardDescription>Stock sector, or the fund&apos;s category</CardDescription>
      </CardHeader>
      <CardContent>
        {!shown.length ? (
          <div className="grid h-44 place-items-center rounded-lg border border-dashed border-hairline text-sm text-muted-foreground">
            No holdings in this scope.
          </div>
        ) : (
          <ul className="grid gap-2.5">
            {shown.map((s) => (
              <li key={s.label} className="grid gap-1" title={`${s.label}: ${formatCents(s.valueCents, { currency })}`}>
                <div className="flex items-baseline gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{s.label}</span>
                  <Money cents={s.valueCents} currency={currency} hideCents className="text-xs text-muted-foreground" />
                  <span className="num w-12 text-right text-xs font-medium">{formatBps(s.weightBps, { digits: 1 })}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-networth" style={{ width: `${Math.max(2, (s.weightBps / max) * 100)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const CLASS_LABEL: Record<string, string> = { investment: "Brokerage", retirement: "Retirement" };

export function InvestmentAccountsCard({
  accounts,
  performance,
  currency,
}: {
  accounts: InvestmentAccountView[];
  performance: PerformanceView;
  currency: string;
}) {
  const total = accounts.reduce((a, x) => a + x.valueCents, 0);
  const perfBy = new Map(performance.accounts.map((p) => [p.id, p]));
  const period = PERFORMANCE_PERIOD_LABELS[performance.period];
  const shown = accounts.filter((a) => !a.isHidden);
  const hidden = accounts.length - shown.length;
  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2">
          <Landmark className="size-4 text-muted-foreground" aria-hidden /> Accounts
        </CardTitle>
        <CardDescription>
          <span className="num">{shown.length}</span> account{shown.length === 1 ? "" : "s"}
          {hidden > 0 && (
            <>
              {" "}
              (+<span className="num">{hidden}</span> hidden)
            </>
          )}{" "}
          · <span className="num">{formatCents(total, { currency, hideCents: true })}</span>
        </CardDescription>
      </CardHeader>
      {shown.length === 0 ? (
        <p className="border-t border-hairline px-6 py-6 text-sm text-muted-foreground">No investment accounts in this scope.</p>
      ) : (
        <ul className="divide-y divide-hairline border-t border-hairline">
          {shown.map((a) => {
            const perf = perfBy.get(a.id);
            const balanceOnly = perf?.method === "balance" && !!perf.trackedFrom;
            return (
              <li key={a.id} className="flex items-center gap-3 px-6 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium" title={a.name}>
                    {a.name}
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    {a.isManual && <span className="shrink-0 rounded-full border border-hairline px-1.5 text-[10px]">Manual</span>}
                    {balanceOnly && (
                      <span
                        className="shrink-0 rounded-full border border-hairline px-1.5 text-[10px]"
                        title="No holdings history: only linked transfers and reported contributions count as money in or out"
                      >
                        Balance only
                      </span>
                    )}
                    <span className="truncate">
                      {CLASS_LABEL[a.accountClass] ?? "Other"}
                      {a.institution && a.institution !== "Manual" && ` · ${a.institution}`} · <span className="num">{a.holdingCount}</span> holding
                      {a.holdingCount === 1 ? "" : "s"}
                    </span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <Money cents={a.valueCents} currency={currency} hideCents className="block text-sm" />
                  {perf && perf.returnBps !== null && (
                    <span
                      className="text-xs text-muted-foreground"
                      title={`Return over ${period.long}; growth ${formatCents(perf.growthCents, { currency, hideCents: true, signDisplay: "exceptZero" })}`}
                    >
                      <span className={cn("num", perf.returnBps > 0 ? "text-inflow" : perf.returnBps < 0 ? "text-outflow" : "")}>
                        {formatBps(perf.returnBps, { signDisplay: "exceptZero" })}
                      </span>{" "}
                      {period.short}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
