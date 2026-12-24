"use client";

import { Scale } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { UserAvatar } from "@/components/shell/user-avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { setHouseholdSplitAction } from "@/lib/actions/transactions";
import type { SplitShares } from "@/lib/db/schema/types";
import { inBatches } from "@/lib/in-batches";
import { allocateCents, decimalToScaled } from "@/lib/money";
import { cn } from "@/lib/utils";

export interface SplitMember {
  id: string;
  displayName: string;
  avatarColor: string | null;
}

const bpsToPct = (bps: number) => (bps / 100).toFixed(2).replace(/\.?0+$/, "");

function pctToBps(v: string): number | null {
  const s = v.trim();
  if (!/^\d{1,3}(\.\d{0,2})?$/.test(s)) return null;
  const bps = Number(decimalToScaled(s, 2));
  return bps <= 10000 ? bps : null;
}

/**
 * Household split-ratio tagger: who carries how much of a shared expense. Applies to one or many
 * transactions; "Use household default" clears the override.
 */
export function HouseholdSplitDialog({
  ids,
  members,
  initial,
  householdDefault,
  open,
  onOpenChange,
  onDone,
}: {
  ids: string[];
  members: SplitMember[];
  initial: SplitShares | null;
  householdDefault: SplitShares;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone?: () => void;
}) {
  const start = initial ?? householdDefault;
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(members.map((m) => [m.id, bpsToPct(start[m.id] ?? 0)])),
  );
  const [pending, startTransition] = useTransition();
  const bps = members.map((m) => pctToBps(values[m.id] ?? "0"));
  const invalid = bps.some((b) => b === null);
  const total = invalid ? 0 : (bps as number[]).reduce((a, b) => a + b, 0);

  function preset(shares: number[]) {
    setValues(Object.fromEntries(members.map((m, i) => [m.id, bpsToPct(shares[i] ?? 0)])));
  }

  function submit(shares: Record<string, number> | null) {
    startTransition(async () => {
      const res = await inBatches(ids, (some) => setHouseholdSplitAction({ ids: some, shares }));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(
        shares ? `Split ratio set on ${res.data.updated} transaction${res.data.updated === 1 ? "" : "s"}.` : "Using household default.",
      );
      onOpenChange(false);
      onDone?.();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scale className="size-4" /> Household split ratio
          </DialogTitle>
          <DialogDescription>
            Who carries this expense{ids.length > 1 ? ` (${ids.length} transactions)` : ""}. Used for partner settle-up and
            per-person spending.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="outline" onClick={() => preset(allocateCents(10000, members.map(() => 1)))}>
            Even
          </Button>
          <Button size="xs" variant="outline" onClick={() => preset(members.map((m) => householdDefault[m.id] ?? 0))}>
            Household default
          </Button>
          {members.map((m, i) => (
            <Button key={m.id} size="xs" variant="outline" onClick={() => preset(members.map((_, j) => (j === i ? 10000 : 0)))}>
              100% {m.displayName.split(" ")[0]}
            </Button>
          ))}
        </div>

        <ul className="grid gap-2">
          {members.map((m, i) => (
            <li key={m.id} className="flex items-center gap-3">
              <UserAvatar name={m.displayName} color={m.avatarColor} />
              <span className="min-w-0 flex-1 truncate text-sm">{m.displayName}</span>
              <div className="relative w-28">
                <Input
                  value={values[m.id] ?? ""}
                  inputMode="decimal"
                  onChange={(e) => setValues((v) => ({ ...v, [m.id]: e.target.value }))}
                  className={cn("num h-8 pr-7 text-right", bps[i] === null && "border-destructive")}
                  aria-label={`${m.displayName} share percent`}
                />
                <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-sm text-muted-foreground">%</span>
              </div>
            </li>
          ))}
        </ul>
        <div className="flex justify-end text-sm">
          <span className="text-muted-foreground">Total&nbsp;</span>
          <span className={cn("num font-medium", total === 10000 ? "text-inflow" : "text-warning")}>{bpsToPct(total)}%</span>
        </div>

        <DialogFooter className="sm:justify-between">
          <Button variant="ghost" disabled={pending} onClick={() => submit(null)}>
            Use household default
          </Button>
          <Button
            disabled={pending || invalid || total !== 10000}
            onClick={() => submit(Object.fromEntries(members.map((m, i) => [m.id, bps[i] as number])))}
          >
            {pending && <Spinner />} Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
