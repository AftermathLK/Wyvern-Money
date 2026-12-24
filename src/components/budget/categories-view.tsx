"use client";

import { Eye, EyeOff, FolderPlus, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/page-header";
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
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { deleteCategoryAction, deleteCategoryGroupAction, setCategoryHiddenAction } from "@/lib/actions/categories";
import { callAction } from "@/lib/call-action";
import type { CategoryGroupChoice, CategoryGroupView, CategoryRowView } from "@/lib/data/categories";
import { GROUP_KIND_LABEL } from "@/lib/finance/category-edit";
import { cn } from "@/lib/utils";
import { BudgetNav } from "./budget-nav";
import { CategoryDialog, GroupDialog, type CategoryDialogTarget, type GroupDialogTarget } from "./category-dialogs";

type DialogState =
  | null
  | { kind: "category"; target: CategoryDialogTarget }
  | { kind: "group"; target: GroupDialogTarget }
  | { kind: "delete-category"; row: CategoryRowView }
  | { kind: "delete-group"; group: CategoryGroupView };

function usage(row: CategoryRowView): string {
  const parts = [
    row.transactions > 0 && `${row.transactions.toLocaleString("en-US")} transaction${row.transactions === 1 ? "" : "s"}`,
    row.rules > 0 && `${row.rules} rule${row.rules === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Not used yet";
}

export function CategoriesView({ groups }: { groups: CategoryGroupView[] }) {
  const [dialog, setDialog] = useState<DialogState>(null);
  const [pending, startTransition] = useTransition();
  const close = () => setDialog(null);

  const choices: CategoryGroupChoice[] = useMemo(
    () => groups.map((g) => ({ id: g.id, name: g.name, kind: g.kind, scope: g.scope })),
    [groups],
  );
  const siblingNames = useMemo(() => Object.fromEntries(groups.map((g) => [g.id, g.categories.map((c) => c.name)])), [groups]);
  const groupNames = useMemo(
    () => ({
      family: groups.filter((g) => g.scope === "family").map((g) => g.name),
      personal: groups.filter((g) => g.scope === "personal").map((g) => g.name),
    }),
    [groups],
  );
  const total = groups.reduce((n, g) => n + g.categories.length, 0);

  function setHidden(row: CategoryRowView, hidden: boolean) {
    startTransition(async () => {
      const res = await callAction(() => setCategoryHiddenAction({ id: row.id, hidden }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(hidden ? `${row.name} is hidden from pickers.` : `${row.name} is back in the pickers.`);
    });
  }

  function removeCategory(row: CategoryRowView) {
    startTransition(async () => {
      const res = await callAction(() => deleteCategoryAction({ id: row.id }));
      close();
      if (!res.ok) {
        toast.error(res.error, row.isHidden ? undefined : { action: { label: "Hide it", onClick: () => setHidden(row, true) } });
        return;
      }
      toast.success(`Deleted ${row.name}.`);
    });
  }

  function removeGroup(group: CategoryGroupView) {
    startTransition(async () => {
      const res = await callAction(() => deleteCategoryGroupAction({ id: group.id }));
      close();
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Deleted ${group.name}.`);
    });
  }

  return (
    <>
      <PageHeader
        title="Budget"
        description={`Categories · ${total} in ${groups.length} group${groups.length === 1 ? "" : "s"}`}
        className="mb-4"
        actions={
          <>
            <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "group", target: { mode: "create" } })}>
              <FolderPlus /> New group
            </Button>
            <Button size="sm" onClick={() => setDialog({ kind: "category", target: { mode: "create" } })} disabled={!groups.length}>
              <Plus /> New category
            </Button>
          </>
        }
      />
      <BudgetNav />

      <p className="mb-4 max-w-3xl text-sm text-muted-foreground">
        Family categories are shared by the household; the ones under &ldquo;Only you&rdquo; are yours alone. Hiding a
        category keeps it on the transactions, rules and budgets that use it but leaves it out of the pickers. You can
        also add one from any category picker with <span className="font-medium text-foreground">New category…</span>.
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        {groups.map((group) => (
          <Card key={group.id} className="gap-0 overflow-hidden py-0">
            <div className="flex items-center gap-2 border-b border-hairline bg-muted/40 px-4 py-2.5">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <h2 className="truncate text-sm font-semibold">{group.name}</h2>
                {GROUP_KIND_LABEL[group.kind].toLowerCase() !== group.name.toLowerCase() && (
                  <span className="text-xs text-muted-foreground">{GROUP_KIND_LABEL[group.kind]}</span>
                )}
                {group.scope === "personal" && <Badge variant="outline">Only you</Badge>}
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-7"
                onClick={() => setDialog({ kind: "category", target: { mode: "create", groupId: group.id } })}
                aria-label={`Add a category to ${group.name}`}
              >
                <Plus /> Add
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="ghost" className="size-7" aria-label={`${group.name} actions`}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() =>
                      setDialog({ kind: "group", target: { mode: "edit", id: group.id, name: group.name, kind: group.kind, scope: group.scope } })
                    }
                  >
                    <Pencil /> Rename or change kind…
                  </DropdownMenuItem>
                  {!group.isSystem && (
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={group.categories.length > 0}
                      onSelect={() => setDialog({ kind: "delete-group", group })}
                    >
                      <Trash2 /> {group.categories.length > 0 ? "Delete (empty it first)" : "Delete group…"}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            {group.categories.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">No categories yet.</p>
            ) : (
              <ul>
                {group.categories.map((row) => (
                  <li key={row.id} className="flex items-center gap-3 border-b border-hairline px-4 py-2 last:border-b-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={cn("truncate text-sm", row.isHidden && "text-muted-foreground")}>{row.name}</span>
                        {row.isHidden && (
                          <Badge variant="secondary" className="gap-1">
                            <EyeOff className="size-3" /> Hidden
                          </Badge>
                        )}
                        {row.budgetMode === "rollover_envelope" && (
                          <span className="hidden text-xs text-muted-foreground sm:inline">Rolls over</span>
                        )}
                      </div>
                      <p className="num text-xs text-muted-foreground">{usage(row)}</p>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="icon" variant="ghost" className="size-7" aria-label={`${row.name} actions`} disabled={pending}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() =>
                            setDialog({
                              kind: "category",
                              target: { mode: "edit", id: row.id, name: row.name, groupId: row.groupId, scope: row.scope },
                            })
                          }
                        >
                          <Pencil /> Rename or move…
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setHidden(row, !row.isHidden)}>
                          {row.isHidden ? <Eye /> : <EyeOff />} {row.isHidden ? "Show in pickers" : "Hide from pickers"}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => setDialog({ kind: "delete-category", row })}>
                          <Trash2 /> Delete…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ))}
      </div>

      {dialog?.kind === "category" && (
        <CategoryDialog
          target={dialog.target}
          groups={choices}
          siblingNames={siblingNames}
          onOpenChange={(open) => !open && close()}
        />
      )}
      {dialog?.kind === "group" && (
        <GroupDialog target={dialog.target} existingNames={groupNames} onOpenChange={(open) => !open && close()} />
      )}
      {dialog?.kind === "delete-category" && (
        <AlertDialog open onOpenChange={(open) => !open && close()}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {dialog.row.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                {dialog.row.transactions > 0 || dialog.row.rules > 0
                  ? `It's used by ${usage(dialog.row).toLowerCase()}, so it can't be deleted: hide it instead, or move those to another category first.`
                  : "A category nothing uses can be deleted. If something you can't see still uses it, it stays and you can hide it instead."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              {dialog.row.transactions > 0 || dialog.row.rules > 0 ? (
                !dialog.row.isHidden && (
                  <AlertDialogAction
                    onClick={(e) => {
                      e.preventDefault();
                      setHidden(dialog.row, true);
                      close();
                    }}
                  >
                    <EyeOff /> Hide it
                  </AlertDialogAction>
                )
              ) : (
                <AlertDialogAction
                  variant="destructive"
                  disabled={pending}
                  onClick={(e) => {
                    e.preventDefault();
                    removeCategory(dialog.row);
                  }}
                >
                  {pending && <Spinner />} Delete
                </AlertDialogAction>
              )}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {dialog?.kind === "delete-group" && (
        <AlertDialog open onOpenChange={(open) => !open && close()}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {dialog.group.name}?</AlertDialogTitle>
              <AlertDialogDescription>The group is empty, so nothing else changes.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending}
                onClick={(e) => {
                  e.preventDefault();
                  removeGroup(dialog.group);
                }}
              >
                {pending && <Spinner />} Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
