import { cn } from "@/lib/utils";

/** A headline figure: label, value, and a quiet line under it. */
export function StatTile({
  label,
  children,
  sub,
  className,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  sub?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-xl border border-hairline bg-card px-4 py-3", className)}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 truncate text-xl font-semibold">{children}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** Shown in place of a report when the period has nothing to count. */
export function EmptyReport({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid h-48 place-items-center rounded-xl border border-dashed border-hairline px-4 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

/** Says so when a report starts later than its period because the household's history does. */
export function HistoryNote({ historyStart, label }: { historyStart: string | null; label: string }) {
  if (!historyStart) return null;
  return <p className="-mt-2 mb-4 text-xs text-muted-foreground">Your history starts in {label}, so this report starts there too.</p>;
}
