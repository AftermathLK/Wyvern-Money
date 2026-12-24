"use client";

import { Download } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { YEAR_SHOW_LABELS, YEAR_SHOWS, type YearShow } from "./year-show";

/** Which figure each cell shows (in the URL, so it can be bookmarked) and the year's CSV. */
export function BudgetYearFilters({ show, summary }: { show: YearShow; summary: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  function choose(v: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (v === "used") params.delete("show");
    else params.set("show", v);
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <ToggleGroup type="single" size="sm" variant="outline" value={show} onValueChange={(v) => v && choose(v)} aria-label="What each month shows">
        {YEAR_SHOWS.map((s) => (
          <ToggleGroupItem key={s} value={s} className="px-3">
            {YEAR_SHOW_LABELS[s]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {pending && <Spinner className="size-4 text-muted-foreground" aria-label="Loading" />}
      <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs text-muted-foreground">{summary}</span>
        <Button asChild size="sm" variant="outline">
          <a href="/api/budget/export?period=year" download>
            <Download /> CSV
          </a>
        </Button>
      </div>
    </div>
  );
}
