import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { Sparkline } from "@/components/charts/sparkline";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ForecastData } from "@/lib/data/forecast";
import { dayLabel } from "@/lib/dates";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/** Each checking, savings and cash account's low point over the next 30 days, linking to the Forecast tab. */
export function ForecastSummaryCard({ data }: { data: ForecastData }) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Next {data.horizonDays} days</CardTitle>
        <CardDescription>Lowest projected balance per account</CardDescription>
        <CardAction>
          <Button asChild size="sm" variant="ghost">
            <Link href="/recurring/forecast">
              Forecast <ChevronRight aria-hidden />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {data.accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No checking, savings or cash accounts in this view.</p>
        ) : (
          <ul className="divide-y divide-hairline">
            {data.accounts.map((a) => {
              const flagged = a.status !== "ok";
              return (
                <li key={a.id}>
                  <Link href={`/recurring/forecast?account=${a.id}`} className="flex items-center gap-3 py-2 text-sm hover:text-foreground">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 truncate">
                        {flagged && (
                          <TriangleAlert className={cn("size-3.5 shrink-0", a.status === "overdraft" ? "text-outflow" : "text-warning")} aria-label="Low balance ahead" />
                        )}
                        <span className="truncate">{a.name}</span>
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        lowest <span className="num">{a.projection.lowDate === data.today ? "today" : dayLabel(a.projection.lowDate)}</span>
                        {flagged && a.status === "low" && <> · below {formatCents(a.alertCents, { currency: a.currency, hideCents: true })}</>}
                      </span>
                    </span>
                    <Sparkline points={a.projection.days.map((d) => d.balanceCents)} label={`${a.name} trend`} className="text-muted-foreground" />
                    <Money cents={a.projection.lowCents} currency={a.currency} tone="balance" hideCents className="w-20 shrink-0 text-right" />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
