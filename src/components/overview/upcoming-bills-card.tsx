import { CalendarClock } from "lucide-react";
import Link from "next/link";
import { dayLabel } from "@/lib/dates";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ForecastEntry } from "@/lib/data/recurring";
import { diffDays } from "@/lib/dates";
import { cn } from "@/lib/utils";

export function UpcomingBillsCard({
  entries,
  total,
  today,
  currency,
  days,
}: {
  entries: ForecastEntry[];
  total: number;
  today: string;
  currency: string;
  days: number;
}) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Upcoming bills</CardTitle>
        <CardDescription>
          Next {days} days · <Money cents={-total} currency={currency} hideCents />
        </CardDescription>
        <CardAction>
          <Button asChild size="sm" variant="ghost">
            <Link href="/recurring">Recurring →</Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-hairline py-8 text-center text-sm text-muted-foreground">
            <CalendarClock className="size-5" aria-hidden />
            Nothing due soon.
          </div>
        ) : (
          <ul className="divide-y divide-hairline">
            {entries.slice(0, 8).map((e) => {
              const inDays = diffDays(e.date, today);
              return (
                <li key={`${e.seriesId}-${e.date}`} className="flex items-center gap-3 py-2 text-sm">
                  <div className="w-14 shrink-0 text-xs">
                    <div className={cn("num font-medium", e.overdue ? "text-outflow" : inDays <= 2 ? "text-warning" : "text-foreground")}>
                      {e.overdue ? "Late" : inDays === 0 ? "Today" : dayLabel(e.date)}
                    </div>
                    {!e.overdue && inDays > 0 && <div className="num text-muted-foreground">in {inDays}d</div>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{e.name}</div>
                    {e.accountName && <div className="truncate text-xs text-muted-foreground">{e.accountName}</div>}
                  </div>
                  <Money cents={e.amountCents} currency={e.otherCurrency ?? currency} tone="flow" />
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
