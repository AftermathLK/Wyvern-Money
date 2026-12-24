"use client";

import { Copy, EyeOff, TriangleAlert } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { dismissDuplicatesAction, hideAccountsAction } from "@/lib/actions/accounts";
import { callAction } from "@/lib/call-action";
import type { AccountView } from "@/lib/data/accounts";
import { balancesDisagree } from "@/lib/finance/duplicates";
import { PROVIDER_META } from "@/lib/providers/meta";
import { MergeDialog } from "./merge-dialog";

function DuplicateGroup({ group }: { group: AccountView[] }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const sameBalance = group.every((a) => a.currentBalanceCents === group[0].currentBalanceCents);
  const differ = balancesDisagree(group);

  function dismiss() {
    startTransition(async () => {
      const res = await callAction(() => dismissDuplicatesAction({ accountIds: group.map((a) => a.id) }));
      if (res.ok) toast.success("Got it: they stay separate.");
      else toast.error(res.error);
    });
  }

  return (
    <div className="rounded-xl border border-warning/40 bg-warning/5 px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <Copy className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">
            {differ
              ? `${group.length} accounts share a name and number`
              : `${group.length} accounts look like the same account${sameBalance ? " (same balance)" : ""}`}
          </div>
          <ul className="mt-1 grid gap-0.5 text-xs text-muted-foreground">
            {group.map((a) => (
              <li key={a.id} className="flex items-center gap-2">
                <span className="min-w-0 truncate">
                  {a.name} · {PROVIDER_META[a.provider].name}
                  {a.institutionName ? ` · ${a.institutionName}` : ""}
                </span>
                <Money cents={a.currentBalanceCents} currency={a.currency} tone="balance" className="ml-auto shrink-0" />
              </li>
            ))}
          </ul>
          {differ ? (
            <p className="mt-1.5 flex gap-1.5 text-xs text-warning">
              <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
              <span>
                Balances reported within a day of each other differ, so these are probably different accounts with
                the same label (some banks name several cards alike). If so, choose Not duplicates and rename them in
                Settings. Merging would drop all but one balance from net worth.
              </span>
            </p>
          ) : (
            <p className="mt-1.5 text-xs text-muted-foreground">
              {group[0].foreign ? `Listed ${group.length} times.` : `Counted ${group.length} times in net worth.`} Merge them to keep one, with the others feeding it in the background.
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant={differ ? "default" : "ghost"} disabled={pending} onClick={dismiss}>
            Not duplicates
          </Button>
          <Button size="sm" variant={differ ? "outline" : "default"} onClick={() => setOpen(true)}>
            Review &amp; merge
          </Button>
        </div>
      </div>
      {open && <MergeDialog options={group} initial={group.map((a) => a.id)} open onOpenChange={setOpen} />}
    </div>
  );
}

function EmptyAccounts({ list }: { list: AccountView[] }) {
  const [pending, startTransition] = useTransition();
  function hide() {
    startTransition(async () => {
      const res = await callAction(() => hideAccountsAction({ accountIds: list.map((a) => a.id), hidden: true }));
      if (res.ok) toast.success(`${list.length} account${list.length === 1 ? "" : "s"} hidden. Find them under "Hidden" below.`);
      else toast.error(res.error);
    });
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-hairline bg-card px-4 py-3">
      <EyeOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <span className="font-medium">
          {list.length} empty account{list.length === 1 ? "" : "s"}
        </span>
        <span className="text-muted-foreground">
          {" "}
          with no activity in 90 days: {list.map((a) => a.name).slice(0, 4).join(", ")}
          {list.length > 4 ? ` and ${list.length - 4} more` : ""}
        </span>
      </div>
      <Button size="sm" variant="outline" disabled={pending} onClick={hide}>
        Hide {list.length === 1 ? "it" : "them"}
      </Button>
    </div>
  );
}

/** Merge and hide suggestions above the accounts list (owner's own synced accounts only). */
export function AccountSuggestions({
  accounts,
  duplicateGroups,
  emptyAccountIds,
}: {
  accounts: AccountView[];
  duplicateGroups: string[][];
  emptyAccountIds: string[];
}) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const groups = duplicateGroups
    .map((ids) => ids.map((id) => byId.get(id)).filter((a): a is AccountView => !!a))
    .filter((g) => g.length > 1);
  const empty = emptyAccountIds.map((id) => byId.get(id)).filter((a): a is AccountView => !!a);
  if (!groups.length && !empty.length) return null;
  return (
    <div className="mb-4 grid gap-3">
      {groups.map((g) => (
        <DuplicateGroup key={g.map((a) => a.id).join(",")} group={g} />
      ))}
      {empty.length > 0 && <EmptyAccounts list={empty} />}
    </div>
  );
}
