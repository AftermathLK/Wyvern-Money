"use client";

import { Download } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

/** The filter row of the tax pages: which year (in the address), a summary, and the CSV. */
export function TaxYearFilter({
  year,
  years,
  defaultYear,
  summary,
  exportHref,
}: {
  year: number;
  years: number[];
  defaultYear: number;
  summary?: React.ReactNode;
  exportHref?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  function setYear(v: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (Number(v) === defaultYear) params.delete("year");
    else params.set("year", v);
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Select value={String(year)} onValueChange={setYear}>
        <SelectTrigger size="sm" aria-label="Tax year" className="min-w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {years.map((y) => (
            <SelectItem key={y} value={String(y)}>
              {y}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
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
