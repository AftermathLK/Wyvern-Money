"use client";

import { History, ListPlus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ImportPageData } from "@/lib/data/imports";
import { formatRelativeTime } from "@/lib/dates";
import { BalanceImport } from "./balance-import";
import { TxImport } from "./tx-import";

export function ImportWizard({ data }: { data: ImportPageData }) {
  const [kind, setKind] = useState<"transactions" | "balances">("transactions");
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup type="single" variant="outline" size="sm" value={kind} onValueChange={(v) => v && setKind(v as typeof kind)} aria-label="What to import">
          <ToggleGroupItem value="transactions" className="gap-1.5">
            <ListPlus className="size-3.5" /> Transactions
          </ToggleGroupItem>
          <ToggleGroupItem value="balances" className="gap-1.5">
            <History className="size-3.5" /> Balance history
          </ToggleGroupItem>
        </ToggleGroup>
        {data.recent.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Last import {formatRelativeTime(data.recent[0].createdAt)} ·{" "}
            <Link href="/settings/data" className="underline underline-offset-2 hover:text-foreground">
              history &amp; undo
            </Link>
          </p>
        )}
      </div>
      {kind === "transactions" ? <TxImport data={data} /> : <BalanceImport data={data} />}
    </div>
  );
}
