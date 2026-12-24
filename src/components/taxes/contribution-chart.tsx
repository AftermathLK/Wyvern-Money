"use client";

import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, TooltipCard, TooltipRow, axisCents } from "@/components/charts/chart-kit";
import { CATEGORICAL } from "@/components/charts/palette";
import { formatDateLong, monthTick, type ISODate } from "@/lib/dates";
import { formatCents, type Cents } from "@/lib/money";

type Point = { date: ISODate; cents: Cents };
type Key = "soFar" | "now" | "other";
type Row = { t: number } & Partial<Record<Key, Cents>>;

const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`);
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10) as ISODate;

const COLORS: Record<Key, string> = { soFar: CATEGORICAL[0], now: CATEGORICAL[0], other: CATEGORICAL[1] };
const KEYS: Key[] = ["soFar", "now", "other"];

/** Round numbers from zero to a little past the limit, at most seven of them. */
function ticksTo(top: Cents): Cents[] {
  const power = 10 ** Math.floor(Math.log10(top));
  const step = [0.1, 0.2, 0.5, 1].map((m) => m * power).find((s) => Math.ceil(top / s) <= 6) ?? 2 * power;
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
}

function LegendLine({ color, dashed, label }: { color: string; dashed?: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <svg width="16" height="4" aria-hidden className="shrink-0">
        <line x1="0" y1="2" x2="16" y2="2" stroke={color} strokeWidth="2" strokeDasharray={dashed ? "4 2" : undefined} />
      </svg>
      {label}
    </span>
  );
}

/** A year's 401(k) adding up: what's in, and what the checks to come would add. */
export function ContributionChart({
  year,
  limit,
  soFar,
  now,
  other,
  currency,
}: {
  year: number;
  limit: Cents;
  soFar: Point[];
  now: { label: string; points: Point[] } | null;
  other: { label: string; points: Point[] } | null;
  currency: string;
}) {
  const rows = new Map<number, Row>();
  const add = (key: Key, points: Point[]) => {
    for (const p of points) {
      const t = dayNumber(p.date);
      rows.set(t, { ...(rows.get(t) ?? { t }), [key]: p.cents });
    }
  };
  add("soFar", soFar);
  if (now) add("now", now.points);
  if (other) add("other", other.points);
  const data = [...rows.values()].sort((a, b) => a.t - b.t);
  const top = Math.max(limit, ...data.flatMap((r) => KEYS.map((k) => r[k] ?? 0)));
  const ticks = ticksTo(top * 1.02);
  const labels: Record<Key, string> = { soFar: "So far", now: now?.label ?? "", other: other?.label ?? "" };
  const shown = KEYS.filter((k) => (k === "soFar" ? soFar.length > 1 : k === "now" ? now : other));
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {shown.map((k) => (
          <LegendLine key={k} color={COLORS[k]} dashed={k !== "soFar"} label={labels[k]} />
        ))}
        <LegendLine color="var(--muted-foreground)" label={`The limit, ${formatCents(limit, { currency, hideCents: true })}`} />
      </div>
      <div className="h-56 w-full" role="img" aria-label={`Your 401(k) adding up over ${year}`}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 224 }}>
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={[dayNumber(`${year}-01-01`), dayNumber(`${year}-12-31`)]}
              ticks={["01", "03", "05", "07", "09", "11"].map((m) => dayNumber(`${year}-${m}-01`))}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              tickFormatter={(t: number) => monthTick(isoDay(t).slice(0, 7))}
            />
            <YAxis
              domain={[0, ticks[ticks.length - 1]]}
              ticks={ticks}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={(v: number) => axisCents(v, currency)}
            />
            <ReferenceLine y={limit} stroke="var(--muted-foreground)" strokeOpacity={0.8} />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as Row | undefined;
                if (!active || !r) return null;
                // Where the year so far ends is where the rest of it starts: say it once.
                const told = shown.filter((k) => r[k] !== undefined && (k === "soFar" || r.soFar === undefined || !shown.includes("soFar")));
                return (
                  <TooltipCard title={formatDateLong(isoDay(r.t))}>
                    {told.map((k) => (
                      <TooltipRow key={k} color={COLORS[k]} shape="line" label={labels[k]} value={formatCents(r[k]!, { currency })} />
                    ))}
                  </TooltipCard>
                );
              }}
            />
            {shown.map((k) => (
              <Line
                key={k}
                type="linear"
                dataKey={k}
                stroke={COLORS[k]}
                strokeWidth={2}
                strokeDasharray={k === "soFar" ? undefined : "5 4"}
                connectNulls
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
