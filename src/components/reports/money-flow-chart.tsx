"use client";

import { useEffect, useRef, useState } from "react";
import { Sankey, Tooltip, type SankeyLinkProps, type SankeyNodeProps } from "recharts";
import { TooltipCard, TooltipRow } from "@/components/charts/chart-kit";
import type { FlowNode, FlowRole, MoneyFlow } from "@/lib/finance/money-flow";
import { formatBps, formatCents, percentBps } from "@/lib/money";

/** One hue per kind of money: in (green), spending (rose), savings (violet); uncategorized stays neutral. */
export const FLOW_ROLE_COLOR: Record<FlowRole, string> = {
  income: "var(--inflow)",
  refunds: "color-mix(in oklab, var(--inflow) 55%, var(--card))",
  uncategorizedIn: "var(--cat-other)",
  fromSavings: "var(--networth)",
  fromBalances: "var(--outflow)",
  bills: "var(--outflow)",
  everyday: "color-mix(in oklab, var(--outflow) 60%, var(--card))",
  uncategorizedOut: "var(--cat-other)",
  setAside: "var(--networth)",
  paidBack: "var(--cat-other)",
  leftOver: "var(--inflow)",
};
const HUB_COLOR = "var(--muted-foreground)";

interface ChartNode {
  name: string;
  color: string;
  cents: number;
  side: "in" | "hub" | "out";
}

/** Labels need room beside the bars: narrower than this, the lists under the chart name them instead. */
const LABEL_MIN_WIDTH = 620;
const LABEL_SPACE = 200;
/** The lists under the chart have a long name in full. */
const shortName = (s: string) => (s.length > 23 ? `${s.slice(0, 22).trimEnd()}…` : s);

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Where the money came from (left) and went (right), through one middle bar that both sides fill exactly. Each band's
 * width is its amount. Hover a band or bar for its figure.
 */
export function MoneyFlowChart({ flow, currency }: { flow: MoneyFlow; currency: string }) {
  const [ref, width] = useWidth();
  const labels = width >= LABEL_MIN_WIDTH;
  const nodes: ChartNode[] = [
    ...flow.sources.map((n) => ({ name: n.label, color: FLOW_ROLE_COLOR[n.role], cents: n.cents, side: "in" as const })),
    { name: "Money in", color: HUB_COLOR, cents: flow.total, side: "hub" as const },
    ...flow.targets.map((n) => ({ name: n.label, color: FLOW_ROLE_COLOR[n.role], cents: n.cents, side: "out" as const })),
  ];
  const hub = flow.sources.length;
  const links = [
    ...flow.sources.map((n, i) => ({ source: i, target: hub, value: n.cents })),
    ...flow.targets.map((n, i) => ({ source: hub, target: hub + 1 + i, value: n.cents })),
  ];
  const height = Math.max(240, Math.max(flow.sources.length, flow.targets.length) * 44);
  const money = (c: number) => formatCents(c, { currency, hideCents: true });

  return (
    <div ref={ref} className="w-full" style={{ height }} role="img" aria-label="Where the money came from and where it went">
      {width > 0 && (
        <Sankey
          width={width}
          height={height}
          data={{ nodes, links }}
          sort={false}
          iterations={0}
          nodeWidth={10}
          nodePadding={18}
          linkCurvature={0.5}
          margin={{ top: 8, bottom: 8, left: labels ? LABEL_SPACE : 4, right: labels ? LABEL_SPACE : 4 }}
          node={(p: SankeyNodeProps) => {
            const n = p.payload as unknown as ChartNode;
            const left = n.side === "in";
            const tx = left ? p.x - 8 : p.x + p.width + 8;
            const mid = p.y + p.height / 2;
            return (
              <g>
                <rect x={p.x} y={p.y} width={p.width} height={Math.max(p.height, 1)} rx={2} fill={n.color} />
                {labels && n.side !== "hub" && (
                  <text x={tx} y={mid} textAnchor={left ? "end" : "start"} dominantBaseline="middle" className="fill-foreground text-xs">
                    <tspan>{shortName(n.name)}</tspan>
                    <tspan dx={6} className="num fill-muted-foreground">
                      {money(n.cents)}
                    </tspan>
                  </text>
                )}
              </g>
            );
          }}
          link={(p: SankeyLinkProps) => {
            const source = p.payload.source as unknown as ChartNode;
            const target = p.payload.target as unknown as ChartNode;
            const outer = source.side === "hub" ? target : source;
            return (
              <path
                d={`M${p.sourceX},${p.sourceY} C${p.sourceControlX},${p.sourceY} ${p.targetControlX},${p.targetY} ${p.targetX},${p.targetY}`}
                fill="none"
                stroke={outer.color}
                strokeOpacity={0.3}
                strokeWidth={Math.max(p.linkWidth, 1)}
                className="transition-[stroke-opacity] hover:[stroke-opacity:0.55]"
              />
            );
          }}
        >
          <Tooltip
            isAnimationActive={false}
            content={({ active, payload }) => {
              // Recharts wraps the band or bar in { payload, name, value }; a band's ends are node numbers (or nodes).
              const entry = payload?.[0]?.payload as { payload?: { source?: number | ChartNode; target?: number | ChartNode; side?: string } } | undefined;
              const item = entry?.payload;
              if (!active || !item) return null;
              const end = (v: number | ChartNode | undefined) => (typeof v === "number" ? nodes[v] : v);
              const source = end(item.source);
              const target = end(item.target);
              const node = source && target ? (source.side === "hub" ? target : source) : item.side ? (item as ChartNode) : undefined;
              if (!node) return null;
              return (
                <TooltipCard>
                  <TooltipRow color={node.color} label={node.name} value={money(node.cents)} strong />
                  <TooltipRow label="Share" value={formatBps(percentBps(node.cents, flow.total))} />
                </TooltipCard>
              );
            }}
          />
        </Sankey>
      )}
    </div>
  );
}

/** The chart's figures as a list: what each side holds, in the chart's order. */
export function FlowList({ title, nodes, total, currency }: { title: string; nodes: FlowNode[]; total: number; currency: string }) {
  return (
    <div className="min-w-0">
      <div className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</div>
      <ul className="grid gap-1 text-sm">
        {nodes.map((n) => (
          <li key={n.key} className="flex items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: FLOW_ROLE_COLOR[n.role] }} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{n.label}</span>
            <span className="num text-muted-foreground">{formatBps(percentBps(n.cents, total))}</span>
            <span className="num w-24 text-right">{formatCents(n.cents, { currency, hideCents: true })}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
