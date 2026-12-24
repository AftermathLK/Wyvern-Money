"use client";

import { ArchiveRestore, Eye, EyeOff, Gem, FlipVertical2, Layers, Lock, Merge, Milestone, MoreHorizontal, Pencil, Plus, Settings2, Split, Star, Trash2, Users } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  deleteManualAccountAction,
  makePrimaryAccountAction,
  unmergeAccountAction,
  updateAccountSettingsAction,
} from "@/lib/actions/accounts";
import type { AccountView, MergedSourceView } from "@/lib/data/accounts";
import { ageMs, formatRelativeTime } from "@/lib/dates";
import { DEBT_CLASSES, defaultDebtKind } from "@/lib/finance/debt";
import { countsInNetWorth } from "@/lib/finance/cash-flow";
import { sumCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { AccountSettingsDialog } from "./account-settings-dialog";
import { BalanceDialog } from "./balance-dialog";
import { ACCOUNT_CLASS_ICONS, ACCOUNT_CLASS_LABELS, ACCOUNT_GROUPS, LIABILITY_CLASSES } from "./labels";
import { MergeDialog } from "./merge-dialog";
import { DebtDetailsDialog } from "@/components/planning/debt-details-dialog";
import { callAction } from "@/lib/call-action";
import { SharingDialog, type MemberLite } from "./sharing-dialog";

type DialogKind = "sharing" | "settings" | "balance" | "delete" | "merge" | "debt";

const sideOf = (a: AccountView) => (LIABILITY_CLASSES.has(a.accountClass) ? "liability" : "asset");

/** Accounts `account` could be merged with: mine, synced, unarchived, same side and currency. */
export function mergeOptionsFor(account: AccountView, all: AccountView[]): AccountView[] {
  const ok = (a: AccountView) =>
    a.accessLevel === "owner" && a.provider !== "manual" && !a.isArchived && a.currency === account.currency && sideOf(a) === sideOf(account);
  return ok(account) ? all.filter(ok) : [];
}

/** Another feed merged into an account: unmerge it, or show it as the account instead. */
function SourceRow({ source, primaryName }: { source: MergedSourceView; primaryName: string }) {
  const [confirm, setConfirm] = useState(false);
  const [pending, startTransition] = useTransition();
  function promote() {
    startTransition(async () => {
      const res = await callAction(() => makePrimaryAccountAction({ accountId: source.id }));
      if (res.ok) toast.success(`Now showing the ${source.connectionName} copy.`);
      else toast.error(res.error);
    });
  }
  function unmerge() {
    startTransition(async () => {
      const res = await callAction(() => unmergeAccountAction({ accountId: source.id }));
      if (res.ok) {
        toast.success(`${source.name} is a separate account again.`, {
          description: res.data.personal ? "Only you can see it. To share it, open its menu and choose Sharing & access." : undefined,
        });
      } else toast.error(res.error);
      setConfirm(false);
    });
  }
  return (
    <li className="flex items-center gap-3 py-1.5 pr-4 pl-16 text-xs text-muted-foreground">
      <Layers className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        Also from <span className="text-foreground">{source.connectionName}</span>
        {source.name !== primaryName ? ` · ${source.name}` : ""}
      </span>
      <span className="text-right">
        <Money cents={source.currentBalanceCents} currency={source.currency} tone="balance" />
        <BalanceAge at={source.balanceUpdatedAt} synced />
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`Actions for the ${source.connectionName} copy`} disabled={pending}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={promote}>
            <Star /> Show this copy instead
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirm(true)}>
            <Split /> Unmerge…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unmerge the {source.connectionName} copy?</AlertDialogTitle>
            <AlertDialogDescription>
              It becomes a separate account again with its own transactions, and counts in net worth on its own. {primaryName}{" "}
              keeps everything else. If {primaryName} is personal, the copy is personal too.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={unmerge} disabled={pending}>
              Unmerge
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** A synced balance the institution hasn't refreshed for this long is flagged (its bank link likely needs attention). */
const STALE_AFTER_MS = 5 * 86_400_000;

function BalanceAge({ at, synced }: { at: Date | null; synced: boolean }) {
  const time = at ? new Date(at) : null;
  const stale = synced && !!time && ageMs(time) > STALE_AFTER_MS;
  return (
    <div
      className={cn("text-[11px] text-muted-foreground", stale && "text-warning")}
      title={stale ? `Balance last reported by the institution on ${time!.toLocaleDateString()}. Its connection may need attention at the provider.` : undefined}
      suppressHydrationWarning
    >
      {time ? formatRelativeTime(time) : "—"}
    </div>
  );
}

function AccountRow({ account, members, all }: { account: AccountView; members: MemberLite[]; all: AccountView[] }) {
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [pending, startTransition] = useTransition();
  const Icon = ACCOUNT_CLASS_ICONS[account.accountClass];
  const isOwner = account.accessLevel === "owner";
  const isManual = account.provider === "manual";
  const canEdit = account.accessLevel !== "viewer";
  const mergeOptions = mergeOptionsFor(account, all);

  function setHidden(hidden: boolean) {
    startTransition(async () => {
      const res = await callAction(() => updateAccountSettingsAction({ accountId: account.id, isHidden: hidden }));
      if (res.ok) toast.success(hidden ? `${account.name} hidden from lists.` : `${account.name} shows in lists again.`);
      else toast.error(res.error);
    });
  }

  function unarchive() {
    startTransition(async () => {
      const res = await callAction(() => updateAccountSettingsAction({ accountId: account.id, isArchived: false }));
      if (res.ok) toast.success(`${account.name} restored.`);
      else toast.error(res.error);
    });
  }

  function remove() {
    startTransition(async () => {
      const res = await callAction(() => deleteManualAccountAction({ accountId: account.id }));
      if (res.ok) toast.success(`${account.name} deleted.`);
      else toast.error(res.error);
      setDialog(null);
    });
  }

  return (
    <li className={cn(account.isArchived && "opacity-60")}>
      <div className="group flex items-center gap-3 px-4 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-hairline bg-surface-raised">
        <Icon className="size-4 text-muted-foreground" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{account.name}</span>
          {account.visibility === "shared" ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Users className="size-3.5 shrink-0 text-networth" aria-label="Shared" />
              </TooltipTrigger>
              <TooltipContent>Shared with household · owner {account.ownerName}</TooltipContent>
            </Tooltip>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Personal" />
              </TooltipTrigger>
              <TooltipContent>Personal — only you can see it</TooltipContent>
            </Tooltip>
          )}
          {account.accessLevel === "viewer" && (
            <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px]">
              <Eye className="size-2.5" /> View only
            </Badge>
          )}
          {account.invertSign && (
            <Tooltip>
              <TooltipTrigger asChild>
                <FlipVertical2 className="size-3.5 shrink-0 text-warning" aria-label="Sign inverted" />
              </TooltipTrigger>
              <TooltipContent>Sign inverted for this account</TooltipContent>
            </Tooltip>
          )}
          {account.mergedSources.length > 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px] text-muted-foreground">
                  <Layers className="size-2.5" /> {account.mergedSources.length + 1} feeds
                </Badge>
              </TooltipTrigger>
              <TooltipContent>Merged: shows the newest balance and transactions of its feeds</TooltipContent>
            </Tooltip>
          )}
          {account.foreign && (
            <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-muted-foreground" title="In another currency than the household's, so in none of its totals">
              {account.currency}: not in totals
            </Badge>
          )}
          {!account.foreign && !account.includeInNetWorth && (
            <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-muted-foreground">
              Not in net worth
            </Badge>
          )}
          {!account.foreign && !account.countsInCashFlow && (
            <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-muted-foreground" title="Left out of income, spending and budgets">
              Not in cash flow
            </Badge>
          )}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {[
            account.institutionName,
            account.mask && `···· ${account.mask}`,
            ACCOUNT_CLASS_LABELS[account.accountClass],
            account.visibility === "shared" && !isOwner && `owned by ${account.ownerName}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>
      <div className="text-right">
        <Money cents={account.currentBalanceCents} currency={account.currency} tone="balance" className="text-sm font-medium" />
        <BalanceAge at={account.balanceUpdatedAt} synced={account.provider !== "manual"} />
      </div>
      {account.isArchived && isOwner ? (
        <Button variant="ghost" size="icon-sm" aria-label="Restore account" disabled={pending} onClick={unarchive}>
          <ArchiveRestore />
        </Button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${account.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onSelect={() => setDialog("sharing")}>
              <Users /> Sharing &amp; access
            </DropdownMenuItem>
            {isOwner && (
              <DropdownMenuItem onSelect={() => setDialog("settings")}>
                <Settings2 /> Settings…
              </DropdownMenuItem>
            )}
            {account.entriesMoveBalance && canEdit && !account.isArchived && (
              <DropdownMenuItem asChild>
                <Link href={`/transactions?account=${account.id}&add=1`}>
                  <Plus /> Add a transaction…
                </Link>
              </DropdownMenuItem>
            )}
            {account.isCollection ? (
              <DropdownMenuItem asChild>
                <Link href={`/investments/collections?c=${account.id}`}>
                  <Gem /> Open collection
                </Link>
              </DropdownMenuItem>
            ) : (
              isManual &&
              canEdit && (
                <DropdownMenuItem onSelect={() => setDialog("balance")}>
                  <Pencil /> Update value…
                </DropdownMenuItem>
              )
            )}
            {DEBT_CLASSES.has(account.accountClass) && canEdit && (
              <DropdownMenuItem onSelect={() => setDialog("debt")}>
                <Milestone /> Debt details…
              </DropdownMenuItem>
            )}
            {mergeOptions.length > 1 && (
              <DropdownMenuItem onSelect={() => setDialog("merge")}>
                <Merge /> Merge with…
              </DropdownMenuItem>
            )}
            {isOwner && (
              <DropdownMenuItem disabled={pending} onSelect={() => setHidden(!account.isHidden)}>
                {account.isHidden ? <Eye /> : <EyeOff />} {account.isHidden ? "Show in lists" : "Hide from lists"}
              </DropdownMenuItem>
            )}
            {isManual && isOwner && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setDialog("delete")}>
                  <Trash2 /> Delete…
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      </div>
      {account.mergedSources.length > 0 && (
        <ul className="-mt-1.5 pb-2">
          {account.mergedSources.map((s) => (
            <SourceRow key={s.id} source={s} primaryName={account.name} />
          ))}
        </ul>
      )}

      {dialog === "merge" && (
        <MergeDialog options={mergeOptions} initial={[account.id]} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {dialog === "sharing" && (
        <SharingDialog account={account} members={members} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {dialog === "settings" && (
        <AccountSettingsDialog account={account} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {dialog === "balance" && <BalanceDialog account={account} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "debt" && (
        <DebtDetailsDialog
          debt={{
            id: account.id,
            name: account.name,
            institution: account.institutionName,
            mask: account.mask,
            currency: account.currency,
            owedCents: -account.currentBalanceCents,
            kind: account.debt?.kind ?? defaultDebtKind(account.accountClass, account.subtype, account.name),
            details: account.debt,
            hint: null,
          }}
          open
          onOpenChange={(o) => !o && setDialog(null)}
        />
      )}
      <AlertDialog open={dialog === "delete"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {account.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {account.isCollection
                ? "This permanently deletes the collection, its items and their photos, and its balance history. This cannot be undone."
                : "This permanently deletes the account, its balance history and its transactions. This cannot be undone."}{" "}
              Archiving keeps history instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove} disabled={pending}>
              Delete permanently
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

export function AccountsList({
  accounts,
  members,
  all = accounts,
  currency,
}: {
  accounts: AccountView[];
  members: MemberLite[];
  /** Every account on the page (merge candidates). */
  all?: AccountView[];
  /** The household's: what each group adds up in. */
  currency: string;
}) {
  const groups = ACCOUNT_GROUPS.map((g) => ({
    ...g,
    items: accounts.filter((a) => g.classes.includes(a.accountClass)),
  })).filter((g) => g.items.length);

  return (
    <div className="grid grid-cols-1 gap-4">
      {groups.map((g) => {
        const total = sumCents(g.items.filter((a) => countsInNetWorth(a) && !a.isArchived).map((a) => a.currentBalanceCents));
        return (
          <section key={g.key} className="overflow-hidden rounded-xl border border-hairline bg-card">
            <header className="flex items-center justify-between border-b border-hairline px-4 py-2.5">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {g.label} <span className="num ml-1 normal-case">({g.items.length})</span>
              </h3>
              <Money cents={total} tone="balance" currency={currency} className="text-sm font-medium" />
            </header>
            <ul className="divide-y divide-hairline">
              {g.items.map((a) => (
                <AccountRow key={a.id} account={a} members={members} all={all} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
