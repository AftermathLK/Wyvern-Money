"use client";

import { useRouter } from "next/navigation";
import { ResponsiveContainer, Tooltip, Treemap, type TreemapNode } from "recharts";
import { CATEGORICAL, CATEGORICAL_OTHER, TooltipCard, TooltipRow } from "@/components/charts/chart-kit";
import type { FlowTreeGroup } from "@/lib/data/report-pages";
import { formatBps, formatCents, percentBps } from "@/lib/money";

const hue = (h: number | null) => (h === null ? CATEGORICAL_OTHER : CATEGORICAL[h]);

interface Tile {
  [key: string]: unknown;
  name: string;
  value: number;
  group: string;
  color: string;
  href: string | null;
}

/** A tile's text needs this much room; smaller tiles are named in the tooltip and the list beside. */
const LABEL_W = 64;
const LABEL_H = 34;

/**
 * Spending by category, each tile's area its amount, grouped and colored by budget group. Only categories that spent
 * more than came back get a tile: a net refund can't be an area, so the page lists those under the chart.
 */
export function SpendingTreemap({ groups, currency, shown }: { groups: FlowTreeGroup[]; currency: string; shown: number }) {
  const router = useRouter();
  const data = groups
    .map((g) => ({
      name: g.label,
      children: g.rows
        .filter((r) => r.total > 0)
        .map((r): Tile => ({ name: r.label, value: r.total, group: g.label, color: hue(g.hue), href: r.href })),
    }))
    .filter((g) => g.children.length);
  const money = (c: number) => formatCents(c, { currency, hideCents: true });

  return (
    <div className="h-80 w-full" role="img" aria-label="Spending by category">
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 320 }}>
        <Treemap
          data={data}
          dataKey="value"
          nameKey="name"
          isAnimationActive={false}
          aspectRatio={4 / 3}
          content={(node: TreemapNode) => {
            if (node.depth !== 2) return <g />;
            const p = node as TreemapNode & Partial<Tile>;
            const big = p.width >= LABEL_W && p.height >= LABEL_H;
            return (
              <g
                onClick={p.href ? () => router.push(p.href!) : undefined}
                className={p.href ? "cursor-pointer" : undefined}
              >
                <rect
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                  rx={4}
                  fill={`color-mix(in oklab, ${p.color} 42%, var(--card))`}
                  stroke="var(--card)"
                  strokeWidth={2}
                  className="transition-opacity hover:opacity-80"
                />
                <rect x={p.x + 1} y={p.y + 1} width={Math.min(3, p.width)} height={Math.max(p.height - 2, 0)} rx={1.5} fill={p.color} />
                {big && (
                  <text x={p.x + 8} y={p.y + 16} className="pointer-events-none fill-foreground text-xs font-medium">
                    <tspan>{p.name.length > p.width / 7 ? `${p.name.slice(0, Math.max(3, Math.floor(p.width / 7) - 1))}…` : p.name}</tspan>
                    <tspan x={p.x + 8} dy={14} className="num fill-muted-foreground font-normal">
                      {money(p.value)}
                    </tspan>
                  </text>
                )}
              </g>
            );
          }}
        >
          <Tooltip
            isAnimationActive={false}
            content={({ active, payload }) => {
              const t = payload?.[0]?.payload as Tile | undefined;
              if (!active || !t || t.group === undefined) return null;
              return (
                <TooltipCard title={t.group}>
                  <TooltipRow color={t.color} label={t.name} value={money(t.value)} strong />
                  <TooltipRow label="Share of tiles" value={formatBps(percentBps(t.value, shown))} />
                  {t.href && <div className="pt-0.5 text-muted-foreground">Click to list its transactions</div>}
                </TooltipCard>
              );
            }}
          />
        </Treemap>
      </ResponsiveContainer>
    </div>
  );
}

/** The groups beside the treemap: hue, total and share (the tiles' own list is the tooltip and Categories). */
export function TreemapLegend({ groups, currency, shown }: { groups: FlowTreeGroup[]; currency: string; shown: number }) {
  return (
    <ul className="grid gap-1 text-sm">
      {groups
        .filter((g) => g.rows.some((r) => r.total > 0))
        .map((g) => {
          const tiles = g.rows.reduce((n, r) => n + (r.total > 0 ? r.total : 0), 0);
          return (
            <li key={g.key} className="flex items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-sm" style={{ background: hue(g.hue) }} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{g.label}</span>
              <span className="num text-muted-foreground">{formatBps(percentBps(tiles, shown))}</span>
              <span className="num w-24 text-right">{formatCents(tiles, { currency, hideCents: true })}</span>
            </li>
          );
        })}
    </ul>
  );
}
