"use client";

import { Download } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PERIOD_LABELS, REPORT_PERIODS, VIEW_LABELS, type FlowView, type ReportPeriod } from "@/lib/finance/reports";

/**
 * The one filter row above a report: how far back (the month picker sets where it ends), which
 * flows, and the CSV of what's on screen. Choices live in the URL so a report can be bookmarked.
 */
export function ReportFilters({
  period,
  periods = REPORT_PERIODS,
  defaultPeriod = "12m",
  view,
  views,
  exportHref,
  summary,
}: {
  period?: ReportPeriod;
  /** The choices offered (Flow adds one month) and the one the URL leaves out. */
  periods?: readonly ReportPeriod[];
  defaultPeriod?: ReportPeriod;
  view?: FlowView;
  views?: readonly FlowView[];
  exportHref?: string;
  summary?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  function setParam(key: string, value: string, fallback: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (value === fallback) params.delete(key);
    else params.set(key, value);
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {period && (
        <Select value={period} onValueChange={(v) => setParam("period", v, defaultPeriod)}>
          <SelectTrigger size="sm" aria-label="Period" className="min-w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {periods.map((p) => (
              <SelectItem key={p} value={p}>
                {PERIOD_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {view && views && (
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={view}
          onValueChange={(v) => v && setParam("view", v, "spending")}
          aria-label="What to show"
        >
          {views.map((v) => (
            <ToggleGroupItem key={v} value={v} className="px-3">
              {VIEW_LABELS[v]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {pending && <Spinner className="size-4 text-muted-foreground" aria-label="Loading" />}
      <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
        {summary && <span className="text-xs text-muted-foreground">{summary}</span>}
        {exportHref && (
          <Button asChild size="sm" variant="outline">
            <a href={exportHref} download>
              <Download /> CSV
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}
