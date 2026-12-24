import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "./page-header";

/** Clean placeholder for routes that land in a later phase (navigation never 404s). */
export function PhasePlaceholder({
  title,
  description,
  icon: Icon,
  phase,
  bullets,
}: {
  title: string;
  description: string;
  icon: LucideIcon;
  phase: 2 | 3;
  bullets: string[];
}) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <section className="relative overflow-hidden rounded-2xl border border-hairline bg-card/60 p-8 sm:p-10">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-networth/10 blur-3xl"
        />
        <div className="relative flex max-w-xl flex-col gap-5">
          <div className="flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-xl border border-hairline bg-surface-raised">
              <Icon className="size-5 text-networth" />
            </span>
            <Badge variant="outline" className="border-networth/30 text-networth">
              Arrives in Phase {phase}
            </Badge>
          </div>
          <ul className="grid gap-2 text-sm text-muted-foreground">
            {bullets.map((b) => (
              <li key={b} className="flex gap-2">
                <span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
                {b}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <Link href="/transactions">Review transactions</Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link href="/accounts">Accounts &amp; connections</Link>
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
