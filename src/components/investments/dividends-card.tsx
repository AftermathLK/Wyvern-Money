"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { HoldingRowView } from "@/lib/data/investments";
import { dayLabel, type ISODate } from "@/lib/dates";
import { dividendHoldingsOf, dividendSummary, frequencyLabel, type DividendGroup } from "@/lib/finance/dividends";
import { formatBps, formatCents, type Cents } from "@/lib/money";

function Tile({ label, children, sub }: { label: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-hairline px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="num mt-0.5 truncate text-lg font-semibold">{children}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** "VTI", "VTI and VOO", "VTI, VOO and 2 more". */
function nameList(names: string[], max = 2): string {
  if (names.length <= 1) return names.join("");
  if (names.length <= max) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

const yieldText = (bps: number | null) => (bps === null ? "—" : formatBps(bps, { digits: 2 }));

export function DividendsCard({
  holdings,
  currency,
  today,
  balanceOnly,
}: {
  holdings: HoldingRowView[];
  currency: string;
  today: ISODate;
  balanceOnly: number;
}) {
  const s = dividendSummary(dividendHoldingsOf(holdings), today);
  const money = (c: Cents, hideCents = false) => formatCents(c, { currency, hideCents });
  const exText = (d: ISODate) => (d < today ? `${dayLabel(d)}, due` : dayLabel(d));
  const group = (g: DividendGroup) => `${nameList(g.names, 3)}, ${money(g.valueCents, true)}`;
  // Every holding that could pay is waiting for its dividend history (e.g. history fetched before dividends were kept).
  const waiting = s.rows.length === 0 && s.none.count === 0 && s.unknown.count > 0;

  return (
    <Card className="mb-4 gap-4">
      <CardHeader>
        <CardTitle>Dividends</CardTitle>
        <CardDescription>What the shares you hold now pay in a year, and when they next go ex-dividend.</CardDescription>
      </CardHeader>
      <CardContent className="@container grid grid-cols-1 gap-3">
        {!holdings.length ? (
          <p className="text-sm text-muted-foreground">No holdings in this scope.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 @3xl:grid-cols-4">
              <Tile label="A year" sub={waiting ? "Nothing known yet" : "at today's shares"}>
                {waiting ? "—" : money(s.yearCents)}
              </Tile>
              <Tile label="Yield" sub={s.yieldBps === null ? "Nothing known yet" : `on ${money(s.valueCents, true)} today`}>
                {yieldText(s.yieldBps)}
              </Tile>
              <Tile label="Yield on cost" sub={waiting ? "Nothing known yet" : s.yieldOnCostBps === null ? "No cost reported" : `on ${money(s.costCents, true)} paid`}>
                {yieldText(s.yieldOnCostBps)}
              </Tile>
              <Tile label="Next ex-dividend" sub={s.next ? nameList(s.next.names) : waiting ? "Nothing known yet" : "No regular payments"}>
                {s.next ? (s.next.date < today ? `${dayLabel(s.next.date)}, due` : `About ${dayLabel(s.next.date)}`) : "—"}
              </Tile>
            </div>
            {s.rows.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-hairline text-left text-xs text-muted-foreground">
                      <th className="w-full py-2 pr-2 font-normal">Security</th>
                      <th className="hidden py-2 pr-2 font-normal whitespace-nowrap @xl:table-cell">Pays</th>
                      <th className="py-2 pr-2 text-right font-normal whitespace-nowrap">A year</th>
                      <th className="py-2 pr-2 text-right font-normal whitespace-nowrap">Yield</th>
                      <th className="hidden py-2 pr-2 text-right font-normal whitespace-nowrap @lg:table-cell">On cost</th>
                      <th className="hidden py-2 text-right font-normal whitespace-nowrap @md:table-cell">Next ex-date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((r) => (
                      <tr key={r.key} className="border-b border-hairline last:border-0">
                        <td className="w-full max-w-0 py-2 pr-2">
                          <div className="truncate">
                            {r.ticker && <span className="mr-1.5 font-medium">{r.ticker}</span>}
                            <span className={r.ticker ? "text-muted-foreground" : undefined}>{r.name}</span>
                          </div>
                        </td>
                        <td className="hidden py-2 pr-2 whitespace-nowrap text-muted-foreground @xl:table-cell">{frequencyLabel(r.perYear)}</td>
                        <td className="num py-2 pr-2 text-right whitespace-nowrap">{money(r.yearCents)}</td>
                        <td className="num py-2 pr-2 text-right whitespace-nowrap">{yieldText(r.yieldBps)}</td>
                        <td className="num hidden py-2 pr-2 text-right whitespace-nowrap text-muted-foreground @lg:table-cell">{yieldText(r.yieldOnCostBps)}</td>
                        <td className="num hidden py-2 text-right whitespace-nowrap @md:table-cell">
                          {r.nextEx ? exText(r.nextEx) : <span className="text-muted-foreground">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {waiting ? "No holding here has a year of dividend history yet." : "Nothing held here paid a dividend in the last 12 months."}
              </p>
            )}
            <div className="grid gap-1 text-xs text-muted-foreground">
              {s.none.count > 0 && s.rows.length > 0 && <p>Paid nothing in the last 12 months: {group(s.none)}.</p>}
              {s.cash.count > 0 && <p>Cash and money market funds pay interest daily, which isn&apos;t listed as dividends, so it isn&apos;t counted ({group(s.cash)}).</p>}
              {s.unknown.count > 0 && (
                <p>
                  {s.unknown.count === 1 ? "One holding has" : `${s.unknown.count} holdings have`} no dividend history here yet (no ticker, or less than a
                  year of prices and dividends fetched so far) and {s.unknown.count === 1 ? "is" : "are"} left out: {group(s.unknown)}.
                </p>
              )}
              <p>
                A year is each security&apos;s newest year of payments (its last 4 if it pays quarterly, 12 if monthly; else the last 12 months&apos;) ×
                the shares held now. Ex-dividend dates are estimated from that schedule: shares owned before that day get the payment. A mutual
                fund&apos;s year-end capital gains may be listed among its dividends.
              </p>
              {balanceOnly > 0 && (
                <p>
                  {balanceOnly} account{balanceOnly === 1 ? " reports" : "s report"} only a balance, without its holdings, so {balanceOnly === 1 ? "it isn't" : "they aren't"} here.
                </p>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
