"use client";

import { Pencil } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { saveFundCostAction } from "@/lib/actions/investments";
import { callAction } from "@/lib/call-action";
import type { HoldingRowView } from "@/lib/data/investments";
import {
  expenseInputText,
  FEE_GROWTH_DEFAULT_BPS,
  FEE_GROWTH_MAX_BPS,
  feeHoldingsOf,
  formatAverageExpense,
  formatExpense,
  fundCosts,
  parseExpense,
  type FundCostRow,
} from "@/lib/finance/fund-fees";
import { formatShare, parseShare } from "@/lib/finance/target-mix";
import { formatBps, formatCents, type Cents } from "@/lib/money";

const SOURCE_TEXT: Record<FundCostRow["source"], string | null> = { yahoo: null, typed: "typed", mixed: "typed and Yahoo's", unknown: null };

function Tile({ label, children, sub }: { label: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-hairline px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="num mt-0.5 text-lg font-semibold">{children}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

export function FundCostsCard({ holdings, currency, balanceOnly }: { holdings: HoldingRowView[]; currency: string; balanceOnly: number }) {
  const [growth, setGrowth] = useState(formatShare(FEE_GROWTH_DEFAULT_BPS));
  const [editing, setEditing] = useState<FundCostRow | null>(null);
  const typedGrowth = parseShare(growth);
  const growthOk = typedGrowth !== null && typedGrowth <= FEE_GROWTH_MAX_BPS;
  const s = fundCosts(feeHoldingsOf(holdings), growthOk ? typedGrowth : FEE_GROWTH_DEFAULT_BPS);
  const money = (c: Cents, hideCents = false) => formatCents(c, { currency, hideCents });
  const fetchedBy = new Map(holdings.map((h) => [h.key, h.fetchedExpensePpm]));

  return (
    <Card className="mb-4 gap-4">
      <CardHeader>
        <CardTitle>Fund costs</CardTitle>
        <CardDescription>What the funds you hold charge each year, and what that takes over time.</CardDescription>
      </CardHeader>
      <CardContent className="@container grid grid-cols-1 gap-3">
        {!s.rows.length ? (
          <p className="text-sm text-muted-foreground">No funds held in this scope. Stocks, bonds, crypto and cash have no fund cost.</p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-2 @3xl:grid-cols-[2fr_3fr]">
              <div className="grid grid-cols-2 gap-2">
                <Tile
                  label="Average fund cost"
                  sub={s.averageFundPpm === null ? "No fund's cost is known yet" : `a year, over ${money(s.knownFundValueCents, true)} in funds`}
                >
                  {s.averageFundPpm === null ? "Not known" : formatAverageExpense(s.averageFundPpm)}
                </Tile>
                <Tile label="A year" sub="at today's values">
                  {money(s.yearlyCents)}
                </Tile>
              </div>
              {s.drag.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {s.drag.map((d) => (
                    <Tile key={d.years} label={`Over ${d.years} years`} sub={`${formatBps(d.takesBps, { digits: 1 })} of the end value`}>
                      {money(d.takesCents, true)}
                    </Tile>
                  ))}
                </div>
              )}
            </div>
            {s.drag.length > 0 && (
              <p className="text-sm leading-7 text-muted-foreground">
                Over time, it takes the costs plus what that money would have earned: on {money(s.baseCents, true)}, nothing more added,
                growing{" "}
                <span className="relative inline-block w-16 align-middle">
                  <Input
                    aria-label="Growth a year before costs"
                    inputMode="decimal"
                    value={growth}
                    onChange={(e) => setGrowth(e.target.value)}
                    aria-invalid={!growthOk}
                    className="num h-7 pr-6 text-right"
                  />
                  <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                </span>{" "}
                a year before costs.
                {!growthOk && <span className="ml-2 text-destructive">Type a growth from 0 to {formatShare(FEE_GROWTH_MAX_BPS)}%.</span>}
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-hairline text-left text-xs text-muted-foreground">
                    <th className="w-full py-2 pr-2 font-normal">Fund</th>
                    <th className="hidden py-2 pr-2 text-right font-normal @xl:table-cell">Value</th>
                    <th className="py-2 pr-2 text-right font-normal whitespace-nowrap">Cost a year</th>
                    <th className="py-2 pr-2 text-right font-normal whitespace-nowrap">Amount</th>
                    <th className="w-8 py-2 font-normal">
                      <span className="sr-only">Type a cost</span>
                    </th>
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
                      <td className="num hidden py-2 pr-2 text-right whitespace-nowrap text-muted-foreground @xl:table-cell">{money(r.valueCents, true)}</td>
                      <td className="py-2 pr-2 text-right whitespace-nowrap">
                        {r.ppm === null ? (
                          <span className="text-muted-foreground">Not known</span>
                        ) : (
                          <>
                            <span className="num">{formatExpense(r.ppm)}</span>
                            {SOURCE_TEXT[r.source] && (
                              <span className="ml-1.5 rounded border border-border px-1 text-[11px] text-muted-foreground">{SOURCE_TEXT[r.source]}</span>
                            )}
                          </>
                        )}
                        {r.ppm !== null && r.unknownCount > 0 && <div className="text-[11px] text-muted-foreground">not known in {r.unknownCount} account{r.unknownCount === 1 ? "" : "s"}</div>}
                      </td>
                      <td className="num py-2 pr-2 text-right whitespace-nowrap">{r.ppm === null ? <span className="text-muted-foreground">—</span> : money(r.yearlyCents)}</td>
                      <td className="py-1 text-right">
                        {r.editableIds.length > 0 && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-7"
                            aria-label={`Type the cost of ${r.ticker ?? r.name}`}
                            title="Type the cost"
                            onClick={() => setEditing(r)}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="grid gap-1 text-xs text-muted-foreground">
              {s.unknownCount > 0 && (
                <p>
                  {s.unknownCount} fund{s.unknownCount === 1 ? "" : "s"} ({money(s.unknownFundValueCents, true)}) {s.unknownCount === 1 ? "has" : "have"} no known
                  cost and {s.unknownCount === 1 ? "is" : "are"} left out of the figures above. Type it from the fund&apos;s fact sheet, or your plan&apos;s
                  fee disclosure for a 401(k) fund.
                </p>
              )}
              <p>
                Costs come from Yahoo&apos;s fund profiles, checked monthly; a cost typed on a holding wins. A fund&apos;s cost comes out of its price,
                so the returns above are already after it.
                {s.otherCount > 0 && ` Stocks, bonds, crypto and cash have no fund cost (${s.otherCount} holding${s.otherCount === 1 ? "" : "s"}, ${money(s.otherValueCents, true)}).`}
              </p>
              {balanceOnly > 0 && (
                <p>
                  {balanceOnly} account{balanceOnly === 1 ? " reports" : "s report"} only a balance, without its funds, so {balanceOnly === 1 ? "it isn't" : "they aren't"} here.
                </p>
              )}
            </div>
          </>
        )}
      </CardContent>
      {editing && <FundCostDialog row={editing} fetchedPpm={fetchedBy.get(editing.key) ?? null} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function FundCostDialog({ row, fetchedPpm, onClose }: { row: FundCostRow; fetchedPpm: number | null; onClose: () => void }) {
  const [value, setValue] = useState(row.ppm !== null && row.source !== "yahoo" ? expenseInputText(row.ppm) : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = row.ticker ?? row.name;
  const editable = row.editableIds.length;

  function send(ppm: number | null, done: string) {
    setError(null);
    startTransition(async () => {
      const res = await callAction(() => saveFundCostAction({ holdingIds: row.editableIds, ppm }));
      if (res.ok) {
        toast.success(done);
        onClose();
      } else setError(res.error);
    });
  }

  function save() {
    const ppm = parseExpense(value);
    if (ppm === null) return setError("Type the cost as a percent a year, from 0 to 10, e.g. 0.04.");
    send(ppm, `Saved the cost of ${label}.`);
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <span className="truncate">Cost of {label}</span> {pending && <Spinner className="size-3.5" />}
          </DialogTitle>
          <DialogDescription>
            Its expense ratio, a percent of what&apos;s in it each year: on the fund&apos;s fact sheet, or your plan&apos;s fee disclosure for a
            401(k) fund.
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 grid-cols-1 gap-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="fund-cost" className="min-w-0 flex-1 font-normal">
              Cost a year
              <span className="ml-2 text-xs text-muted-foreground">{fetchedPpm === null ? "Yahoo has none" : `Yahoo: ${formatExpense(fetchedPpm)}`}</span>
            </Label>
            <div className="relative w-28">
              <Input
                id="fund-cost"
                inputMode="decimal"
                autoFocus
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && save()}
                placeholder={fetchedPpm === null ? "0.05" : expenseInputText(fetchedPpm)}
                className="num h-8 pr-7 text-right"
              />
              <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">%</span>
            </div>
          </div>
          {row.positionCount > 1 && (
            <p className="text-xs text-muted-foreground">
              {editable === row.positionCount
                ? `It's held in ${editable} accounts: saved on each.`
                : `Saved on ${editable} of the ${row.positionCount} accounts holding it: the others are ones you can only view.`}
            </p>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {row.typedEditable ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => send(null, fetchedPpm === null ? `Cleared the cost of ${label}.` : `${label} goes by Yahoo's cost again.`)}
              disabled={pending}
            >
              {fetchedPpm === null ? "Clear" : "Use Yahoo's"}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" onClick={save} disabled={pending}>
              Save
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
