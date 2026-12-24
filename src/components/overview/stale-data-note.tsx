import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { StaleSummary } from "@/lib/data/coverage";

const plural = (n: number, noun: string, one: string, many: string) => `${n} ${noun}${n === 1 ? "" : "s"} ${n === 1 ? one : many}`;

/** One line above Overview when figures may be behind: a connection not syncing or an import gone old. */
export function StaleDataNote({ summary }: { summary: StaleSummary }) {
  const parts = [
    summary.feeds > 0 && plural(summary.feeds, "connection", "isn't syncing", "aren't syncing"),
    summary.imports > 0 && plural(summary.imports, "account", "is waiting for a newer statement", "are waiting for newer statements"),
  ].filter(Boolean);
  if (!parts.length) return null;
  return (
    <Link
      href="/accounts/coverage"
      className="mb-4 flex items-center gap-2.5 rounded-lg border border-warning/30 bg-warning-muted px-3 py-2 text-sm transition-colors hover:border-warning/50"
    >
      <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1">Some figures may be out of date: {parts.join(" and ")}.</span>
      <span className="flex shrink-0 items-center text-muted-foreground">
        Data coverage <ChevronRight className="size-4" aria-hidden />
      </span>
    </Link>
  );
}
