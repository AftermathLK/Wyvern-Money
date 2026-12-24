"use client";

import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, LegendItem, TooltipCard, TooltipRow, axisCents } from "@/components/charts/chart-kit";
import { formatMonthLabel, monthTick, type ISOMonth } from "@/lib/dates";
import type { CashFlowRow, YoyMonth } from "@/lib/finance/reports";
import { formatBps, formatCents } from "@/lib/money";

/** A partial (current) month is drawn lighter: its figures are only "so far". */
const PARTIAL_OPACITY = 0.45;

/** "Jan ’26" on the first tick and on every January; the bare month otherwise. */
function monthTickFormatter(m: string, i: number) {
  return i === 0 || m.endsWith("-01") ? monthTick(m, true) : monthTick(m);
}

function soFar(partial: boolean) {
  return partial ? " · so far" : "";
}

// -------------------------------------------------------------------------------------------------
// Cash flow: income vs spending, then savings rate on its own axis
// -------------------------------------------------------------------------------------------------

function CashFlowTooltip({ r, currency }: { r: CashFlowRow; currency: string }) {
  return (
    <TooltipCard title={`${formatMonthLabel(r.month)}${soFar(r.partial)}`}>
      <TooltipRow color="var(--inflow)" label="Income" value={formatCents(r.incomeCents, { currency })} />
      <TooltipRow color="var(--outflow)" label="Spending" value={formatCents(r.expenseCents, { currency })} />
      {r.savingsCents !== 0 && <TooltipRow label="Set aside" value={formatCents(r.savingsCents, { currency })} />}
      <TooltipRow label="Net" value={formatCents(r.netCents, { currency, signDisplay: "exceptZero" })} strong />
      <TooltipRow
        color="var(--networth)"
        shape="line"
        label="Savings rate"
        value={r.savingsRateBps === null ? "—" : formatBps(r.savingsRateBps)}
      />
    </TooltipCard>
  );
}

export function CashFlowCharts({ rows, currency }: { rows: CashFlowRow[]; currency: string }) {
  // A month so far (a paycheck or two short) gives a meaningless rate: the line skips it.
  const rates = rows.map((r) => ({
    month: r.month,
    rate: r.partial ? null : r.savingsRateBps,
  }));
  const partial = rows.find((r) => r.partial);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <LegendItem color="var(--inflow)" label="Income" shape="square" />
        <LegendItem color="var(--outflow)" label="Spending" shape="square" />
        {partial && <span className="text-xs text-muted-foreground">Lighter: {monthTick(partial.month)} so far</span>}
      </div>
      <div className="h-64 w-full" role="img" aria-label="Income and spending by month">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 256 }}>
          <BarChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="22%">
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis dataKey="month" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={monthTickFormatter} minTickGap={8} />
            <YAxis
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={64}
              tickCount={4}
              tickFormatter={(v: number) => axisCents(v, currency)}
            />
            <Tooltip
              cursor={{ fill: "var(--muted)", opacity: 0.5 }}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as CashFlowRow | undefined;
                return active && r ? <CashFlowTooltip r={r} currency={currency} /> : null;
              }}
            />
            <Bar dataKey="incomeCents" fill="var(--inflow)" radius={[4, 4, 0, 0]} maxBarSize={20} isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.month} fillOpacity={r.partial ? PARTIAL_OPACITY : 1} />
              ))}
            </Bar>
            <Bar dataKey="expenseCents" fill="var(--outflow)" radius={[4, 4, 0, 0]} maxBarSize={20} isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.month} fillOpacity={r.partial ? PARTIAL_OPACITY : 1} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div>
        <LegendItem color="var(--networth)" label="Savings rate" shape="line" />
        <div className="mt-1 h-28 w-full" role="img" aria-label="Savings rate by month">
          <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 112 }}>
            <LineChart data={rates} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={GRID_STROKE} />
              {/* band scale centers each point over its month's bars above */}
              <XAxis dataKey="month" hide scale="band" />
              <YAxis
                tick={AXIS_TICK}
                tickLine={false}
                axisLine={false}
                width={64}
                tickCount={3}
                tickFormatter={(v: number) => formatBps(Math.round(v), { digits: 0 })}
                // Kept within ±100% so one odd month can't flatten the rest; the tooltip has the real figure.
                domain={[(min: number) => Math.max(Math.min(min, 0), -10000), (max: number) => Math.min(Math.max(max, 0), 10000)]}
                allowDataOverflow
              />
              <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.4} />
              <Tooltip
                cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as { month: string } | undefined;
                  const r = p && rows.find((x) => x.month === p.month);
                  return active && r ? <CashFlowTooltip r={r} currency={currency} /> : null;
                }}
              />
              <Line
                type="monotone"
                dataKey="rate"
                stroke="var(--networth)"
                strokeWidth={2}
                dot={{
                  r: 3,
                  strokeWidth: 2,
                  stroke: "var(--card)",
                  fill: "var(--networth)",
                }}
                activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                connectNulls
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// One series by month (a category's trend, a merchant's spending)
// -------------------------------------------------------------------------------------------------

export interface MonthValue {
  month: ISOMonth;
  cents: number;
  partial: boolean;
}

export function MonthBars({
  data,
  color,
  currency,
  label,
  seriesLabel,
  onSelect,
}: {
  data: MonthValue[];
  color: string;
  currency: string;
  /** Accessible name of the chart. */
  label: string;
  seriesLabel: string;
  /** Called with a month when its bar is clicked (drill-down). */
  onSelect?: (month: ISOMonth) => void;
}) {
  return (
    <div className="h-56 w-full" role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 224 }}>
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barCategoryGap="22%">
          <CartesianGrid vertical={false} stroke={GRID_STROKE} />
          <XAxis dataKey="month" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={monthTickFormatter} minTickGap={8} />
          <YAxis
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={64}
            tickCount={4}
            tickFormatter={(v: number) => axisCents(v, currency)}
          />
          <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.4} />
          <Tooltip
            cursor={{ fill: "var(--muted)", opacity: 0.5 }}
            content={({ active, payload }) => {
              const d = payload?.[0]?.payload as MonthValue | undefined;
              return active && d ? (
                <TooltipCard title={`${formatMonthLabel(d.month)}${soFar(d.partial)}`}>
                  <TooltipRow color={color} label={seriesLabel} value={formatCents(d.cents, { currency })} strong />
                  {onSelect && <div className="text-muted-foreground">Click to see its transactions</div>}
                </TooltipCard>
              ) : null;
            }}
          />
          <Bar
            dataKey="cents"
            fill={color}
            radius={[4, 4, 0, 0]}
            maxBarSize={28}
            isAnimationActive={false}
            cursor={onSelect ? "pointer" : undefined}
            onClick={onSelect ? (_: unknown, i: number) => data[i] && onSelect(data[i].month) : undefined}
          >
            {data.map((d) => (
              <Cell key={d.month} fillOpacity={d.partial ? PARTIAL_OPACITY : 1} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// Year over year: this year emphasized, last year in gray
// -------------------------------------------------------------------------------------------------

export function YoyBars({
  months,
  year,
  color,
  currency,
  seriesLabel,
}: {
  months: YoyMonth[];
  year: number;
  color: string;
  currency: string;
  seriesLabel: string;
}) {
  const data = months.map((m) => ({ ...m, tick: m.month.slice(5) }));
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <LegendItem color="var(--cat-other)" label={`${year - 1}`} shape="square" />
        <LegendItem color={color} label={`${year}`} shape="square" />
      </div>
      <div className="h-64 w-full" role="img" aria-label={`${seriesLabel} by month, ${year} against ${year - 1}`}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 256 }}>
          <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="22%">
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis dataKey="month" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(m: string) => monthTick(m)} />
            <YAxis
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={64}
              tickCount={4}
              tickFormatter={(v: number) => axisCents(v, currency)}
            />
            <Tooltip
              cursor={{ fill: "var(--muted)", opacity: 0.5 }}
              content={({ active, payload }) => {
                const m = payload?.[0]?.payload as YoyMonth | undefined;
                if (!active || !m) return null;
                return (
                  <TooltipCard title={monthTick(m.month)}>
                    <TooltipRow color="var(--cat-other)" label={`${year - 1}`} value={formatCents(m.lastCents, { currency })} />
                    <TooltipRow
                      color={color}
                      label={`${year}${m.partial ? " so far" : ""}`}
                      value={m.thisCents === null ? "—" : formatCents(m.thisCents, { currency })}
                      strong
                    />
                    {m.thisCents !== null && (
                      <TooltipRow
                        label="Change"
                        value={formatCents(m.thisCents - m.lastCents, {
                          currency,
                          signDisplay: "exceptZero",
                        })}
                      />
                    )}
                  </TooltipCard>
                );
              }}
            />
            <Bar dataKey="lastCents" fill="var(--cat-other)" radius={[4, 4, 0, 0]} maxBarSize={20} isAnimationActive={false} />
            <Bar dataKey="thisCents" fill={color} radius={[4, 4, 0, 0]} maxBarSize={20} isAnimationActive={false}>
              {data.map((m) => (
                <Cell key={m.month} fillOpacity={m.partial ? PARTIAL_OPACITY : 1} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// Sparkline (a table row's trend; the numbers are beside it)
// -------------------------------------------------------------------------------------------------

export function Sparkline({ values, className }: { values: number[]; className?: string }) {
  const w = 72;
  const h = 20;
  if (values.length < 2) return null;
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const x = (i: number) => (i / (values.length - 1)) * (w - 2) + 1;
  const y = (v: number) => h - 1 - ((v - min) / span) * (h - 2);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={className} aria-hidden>
      {min < 0 && <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity={0.25} />}
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
