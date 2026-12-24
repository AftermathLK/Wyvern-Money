import { CircleCheck, Clock, TriangleAlert, Users } from "lucide-react";
import Link from "next/link";
import { rangeLabel, targetNote } from "@/components/reports/report-text";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { Watchlist } from "@/lib/data/saved-reports";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * Overview: each saved report that has a target, as a bar against it. Shown only to someone who has one (their own
 * personal ones and the household's).
 */
export function WatchlistsCard({ lists, currency }: { lists: Watchlist[]; currency: string }) {
  const money = (c: number) => formatCents(c, { currency, hideCents: true });
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Watchlists</CardTitle>
        <CardDescription>Saved reports with a target</CardDescription>
        <CardAction>
          <Button asChild size="sm" variant="ghost">
            <Link href="/reports/custom">Reports →</Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ul className="space-y-4">
          {lists.map((w) => {
            const s = w.status;
            const bad = s.state === "over";
            const done = s.state === "reached";
            const Icon = bad ? TriangleAlert : done ? CircleCheck : s.pace?.off ? Clock : null;
            return (
              <li key={w.id}>
                <Link
                  href={`/reports/custom?report=${w.id}`}
                  className="-mx-2 block rounded-md px-2 py-1 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                      <span className="truncate">{w.name}</span>
                      {w.scope === "family" && <Users className="size-3.5 shrink-0 text-muted-foreground" aria-label="The household's" />}
                    </span>
                    <span className="num shrink-0 text-sm">
                      {money(s.valueCents)} <span className="text-muted-foreground">of {money(s.targetCents)}</span>
                    </span>
                  </div>
                  <Progress
                    value={Math.min(100, s.shareBps / 100)}
                    aria-label={`${w.name}: ${Math.round(s.shareBps / 100)}% of its target`}
                    className={cn(
                      "my-1.5 h-2",
                      bad && "[&>[data-slot=progress-indicator]]:bg-outflow",
                      done && "[&>[data-slot=progress-indicator]]:bg-inflow",
                    )}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-muted-foreground">
                    <span>{rangeLabel(w.range)}</span>
                    <span className={cn("flex items-center gap-1", bad && "text-outflow", done && "text-inflow", !bad && !done && s.pace?.off && "text-warning")}>
                      {Icon && <Icon className="size-3.5" aria-hidden />}
                      {targetNote(w.target, s.valueCents, money)}
                      {s.pace?.off && !bad && !done && (w.target.direction === "under" ? " · ahead of pace" : " · behind pace")}
                    </span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
