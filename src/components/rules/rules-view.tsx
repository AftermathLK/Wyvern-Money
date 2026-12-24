"use client";

import { ArrowDown, ArrowUp, ListOrdered, MoreHorizontal, Pencil, Play, Plus, Trash2, Users, UserRound } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Switch } from "@/components/ui/switch";
import type { ActionResult } from "@/lib/actions/result";
import { deleteRuleAction, moveRuleAction, setRuleEnabledAction } from "@/lib/actions/rules";
import { callAction } from "@/lib/call-action";
import type { RulesPageData } from "@/lib/data/rules";
import { formatDateLong } from "@/lib/dates";
import { regexProblem } from "@/lib/finance/regex";
import { cn } from "@/lib/utils";
import { ApplyRuleDialog } from "./apply-rule-dialog";
import { RuleDialog } from "./rule-dialog";
import { describeActions, describeConditions } from "./rule-summary";

type Rule = RulesPageData["rules"][number];

export function RulesView({ data, currency }: { data: RulesPageData; currency: string }) {
  const [editing, setEditing] = useState<{ rule: Rule | null; key: number } | null>(null);
  const [applying, setApplying] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [pending, startTransition] = useTransition();

  const accountName = (id: string) => data.accounts.find((a) => a.id === id)?.name;
  const categoryLabel = (id: string) => data.categoryLabels[id] ?? "a category";

  function run(fn: () => Promise<ActionResult<unknown>>, success?: string) {
    startTransition(async () => {
      const res = await callAction(fn);
      if (!res.ok) toast.error(res.error);
      else if (success) toast.success(success);
    });
  }

  const newRule = () => setEditing({ rule: null, key: Date.now() });

  return (
    <div className="grid gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Rules run top to bottom on each new transaction. A rule set to <span className="text-foreground">Stop here</span> ends the list for the
          transactions it matches. Anything no rule categorizes falls through to merchant memory.
        </p>
        <Button size="sm" onClick={newRule} className="shrink-0">
          <Plus /> New rule
        </Button>
      </div>

      {data.rules.length === 0 ? (
        <Empty className="border border-dashed border-hairline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListOrdered />
            </EmptyMedia>
            <EmptyTitle>No rules yet</EmptyTitle>
            <EmptyDescription>
              Rules are for things memory can’t learn on its own: the same store in two categories by amount, renaming cryptic bank text, tagging
              or excluding whole groups of transactions.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" onClick={newRule}>
              <Plus /> Create your first rule
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <Card className="gap-0 divide-y divide-hairline border-hairline py-0">
          {data.rules.map((r, i) => {
            const when = describeConditions(r.conditions, currency, accountName, r.elsewhere);
            const then = describeActions(r.actions, categoryLabel, currency);
            return (
              <div key={r.id} className={cn("flex items-start gap-3 px-4 py-3", !r.isEnabled && "opacity-60")}>
                <div className="flex w-7 shrink-0 flex-col items-center gap-0.5 pt-0.5">
                  <span className="num text-xs text-muted-foreground">{i + 1}</span>
                  {r.canEdit && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Move ${r.name} up`}
                        disabled={pending || i === 0}
                        onClick={() => run(() => moveRuleAction({ id: r.id, direction: "up" }))}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Move ${r.name} down`}
                        disabled={pending || i === data.rules.length - 1}
                        onClick={() => run(() => moveRuleAction({ id: r.id, direction: "down" }))}
                      >
                        <ArrowDown />
                      </Button>
                    </>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{r.name}</span>
                    <Badge variant="outline" className="h-5 gap-1 text-[11px] font-normal">
                      {r.scope === "family" ? <Users className="size-3" /> : <UserRound className="size-3" />}
                      {r.scope === "family" ? "Family" : "Personal"}
                    </Badge>
                    {r.stopProcessing && (
                      <Badge variant="secondary" className="h-5 text-[11px] font-normal">
                        Stop here
                      </Badge>
                    )}
                    {!r.isEnabled && (
                      <Badge variant="secondary" className="h-5 text-[11px] font-normal">
                        Off
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-sm">
                    <span className="text-muted-foreground">When </span>
                    {when.join(" · ") || "any transaction"}
                  </p>
                  {r.conditions.payee?.op === "regex" && regexProblem(r.conditions.payee.value) && (
                    <p className="text-sm text-warning">Never matches: {regexProblem(r.conditions.payee.value)} Edit the rule to fix it.</p>
                  )}
                  <p className="text-sm">
                    <span className="text-muted-foreground">Then </span>
                    {then.join(" · ")}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    <span className="num">{r.visibleMatches}</span> match{r.visibleMatches === 1 ? "" : "es"} in your transactions
                    {r.newestMatch && ` · newest ${formatDateLong(r.newestMatch)}`}
                    {r.createdBy && r.scope === "family" && ` · by ${r.createdBy}`}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Switch
                    checked={r.isEnabled}
                    disabled={!r.canEdit || pending}
                    aria-label={r.isEnabled ? `Turn off ${r.name}` : `Turn on ${r.name}`}
                    onCheckedChange={(v) => run(() => setRuleEnabledAction({ id: r.id, enabled: v }))}
                  />
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {r.canEdit && (
                        <DropdownMenuItem onSelect={() => setEditing({ rule: r, key: Date.now() })}>
                          <Pencil /> Edit
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onSelect={() => setApplying(r)}>
                        <Play /> Run on existing…
                      </DropdownMenuItem>
                      {r.canEdit && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(r)}>
                            <Trash2 /> Delete
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            );
          })}
        </Card>
      )}

      {editing && (
        <RuleDialog
          key={editing.key}
          open
          onOpenChange={(o) => !o && setEditing(null)}
          rule={editing.rule}
          data={data}
          currency={currency}
        />
      )}
      <ApplyRuleDialog rule={applying} data={data} currency={currency} onOpenChange={(o) => !o && setApplying(null)} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              New transactions stop being matched by it. Transactions it already changed keep their payee and category.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const r = deleting;
                if (r) run(() => deleteRuleAction({ id: r.id }), "Rule deleted.");
              }}
            >
              Delete rule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
