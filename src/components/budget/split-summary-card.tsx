import { Users } from "lucide-react";
import { LegendItem } from "@/components/charts/chart-kit";
import { CATEGORICAL } from "@/components/charts/palette";
import { Money } from "@/components/common/money";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { SplitSummary } from "@/lib/data/budget";
import { formatBps, formatCents } from "@/lib/money";

/**
 * Household Contribution & Split Summary. Built only from shared accounts (plus the viewer's own
 * personal accounts for "costs you covered"), so no member's personal accounts are exposed.
 */
export function SplitSummaryCard({ data, currency, monthLabel }: { data: SplitSummary; currency: string; monthLabel: string }) {
  const members = data.members.filter((m) => m.fairShareCents !== 0 || m.defaultBps !== 0);
  const funding = data.fundingIncomeCents + data.fundingTransfersCents;

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Users className="size-4 text-muted-foreground" aria-hidden /> Household split
        </CardTitle>
        <CardDescription>
          {monthLabel} · shared accounts only
          {data.customSplitCount > 0 && ` · ${data.customSplitCount} custom split${data.customSplitCount === 1 ? "" : "s"}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {data.expenseCount === 0 ? (
          <p className="text-muted-foreground">No shared spending this month yet.</p>
        ) : (
          <>
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted-foreground">Shared spending</span>
                <Money cents={data.sharedExpenseCents} currency={currency} className="font-semibold" />
              </div>
              <div
                className="mt-2 flex h-2 w-full gap-0.5 overflow-hidden rounded-full"
                role="img"
                aria-label={members.map((m) => `${m.displayName} ${formatBps(m.effectiveBps, { digits: 0 })}`).join(", ")}
              >
                {members.map((m, i) =>
                  m.fairShareCents > 0 ? (
                    <div
                      key={m.userId}
                      className="h-full first:rounded-l-full last:rounded-r-full"
                      style={{ width: `${Math.max(0, m.effectiveBps) / 100}%`, background: CATEGORICAL[i % CATEGORICAL.length] }}
                    />
                  ) : null,
                )}
              </div>
            </div>
            <ul className="grid gap-2">
              {members.map((m, i) => (
                <li key={m.userId} className="flex items-center gap-2">
                  <LegendItem color={CATEGORICAL[i % CATEGORICAL.length]} label={<span className="text-foreground">{m.displayName}</span>} />
                  <span className="num ml-auto text-xs text-muted-foreground" title="Effective share (household default)">
                    {formatBps(m.effectiveBps, { digits: 0 })}
                    {m.defaultBps !== m.effectiveBps && ` (default ${formatBps(m.defaultBps, { digits: 0 })})`}
                  </span>
                  <Money cents={m.fairShareCents} currency={currency} className="w-24 text-right" />
                </li>
              ))}
            </ul>
          </>
        )}

        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-hairline pt-3">
          <dt className="text-muted-foreground">Into shared accounts</dt>
          <dd className="text-right">
            <Money cents={funding} currency={currency} />
          </dd>
          <dt className="pl-3 text-xs text-muted-foreground">Income deposited</dt>
          <dd className="text-right text-xs text-muted-foreground">
            <span className="num">{formatCents(data.fundingIncomeCents, { currency })}</span>
          </dd>
          <dt className="pl-3 text-xs text-muted-foreground">Transfers in</dt>
          <dd className="text-right text-xs text-muted-foreground">
            <span className="num">{formatCents(data.fundingTransfersCents, { currency })}</span>
          </dd>
          <dt className="font-medium">Shared surplus</dt>
          <dd className="text-right font-medium">
            <Money cents={data.netSharedCents} currency={currency} tone="flow" />
          </dd>
        </dl>

        {data.personallyPaid.count > 0 && (
          <div className="rounded-lg bg-muted/50 p-3 text-xs">
            <div className="font-medium text-foreground">Household costs you covered personally</div>
            <p className="mt-1 text-muted-foreground">
              <span className="num">{formatCents(data.personallyPaid.totalCents, { currency })}</span> in family categories from your
              personal accounts ({data.personallyPaid.count} transaction{data.personallyPaid.count === 1 ? "" : "s"}). Others&apos; share:{" "}
              <span className="num font-medium text-foreground">{formatCents(data.personallyPaid.othersShareCents, { currency })}</span>.
              Only you see this.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
