"use client";

import { BadgePercent, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { useRunner } from "@/components/transactions/use-runner";
import { setFeeKindAction } from "@/lib/actions/fees";
import { FEE_KIND_LABELS, FEE_KINDS, type FeeKind } from "@/lib/finance/fees";

/** A person's choice for one row: a kind, not a fee, or "auto" (its wording decides). */
export type FeeChoice = FeeKind | "none" | "auto";

const DONE: Record<FeeChoice, string> = {
  auto: "Its wording decides again.",
  none: "Not counted as a fee.",
  ...(Object.fromEntries(FEE_KINDS.map((k) => [k, `Counted under ${FEE_KIND_LABELS[k]}.`])) as Record<FeeKind, string>),
};

function Choices({ value, onPick }: { value: FeeChoice; onPick: (v: FeeChoice) => void }) {
  return (
    <DropdownMenuRadioGroup value={value} onValueChange={(v) => v !== value && onPick(v as FeeChoice)}>
      <DropdownMenuRadioItem value="auto">Decide by its wording</DropdownMenuRadioItem>
      <DropdownMenuSeparator />
      {FEE_KINDS.map((k) => (
        <DropdownMenuRadioItem key={k} value={k}>
          {FEE_KIND_LABELS[k]}
        </DropdownMenuRadioItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuRadioItem value="none">Not a fee</DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
}

/** "Fee" inside a transaction's menu: the same choices as on Reports → Fees. */
export function FeeKindSub({ transactionId, value, run }: { transactionId: string; value: FeeChoice; run: ReturnType<typeof useRunner>["run"] }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <BadgePercent /> Fee
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        <Choices value={value} onPick={(kind) => run(() => setFeeKindAction({ transactionId, kind: kind === "auto" ? null : kind }), DONE[kind])} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** A row's menu on Reports → Fees. */
export function FeeRowMenu({ transactionId, value }: { transactionId: string; value: FeeChoice }) {
  const { pending, run } = useRunner();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Change what this fee is" disabled={pending}>
          {pending ? <Spinner /> : <MoreHorizontal />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Count it as</DropdownMenuLabel>
        <Choices value={value} onPick={(kind) => run(() => setFeeKindAction({ transactionId, kind: kind === "auto" ? null : kind }), DONE[kind])} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
