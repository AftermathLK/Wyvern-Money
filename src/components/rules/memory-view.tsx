"use client";

import { BrainCircuit, Check, ChevronDown, MoreHorizontal, Pencil, Search, Trash2, Users, UserRound } from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { CategoryPicker } from "@/components/transactions/category-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { deleteMemoryAction, updateMemoryAction } from "@/lib/actions/learning";
import { callAction } from "@/lib/call-action";
import type { LearningPageData, MemoryView as Memory } from "@/lib/data/learning";
import { cn } from "@/lib/utils";

const PAGE = 100;
const SOURCE_LABEL: Record<Memory["source"], string> = { user: "Your edits", rule: "Rule", ai: "AI, approved", import: "Import" };

/** An entry kept from before general names were left out does nothing any more. */
const statusLabel = (m: Memory) => (m.tooGeneral ? "Not used" : m.confirmed ? "Auto-applies" : "Suggests");

export function MemoryView({ data }: { data: LearningPageData }) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"all" | "family" | "personal">("all");
  const [status, setStatus] = useState<"all" | "auto" | "suggest">("all");
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<Memory | null>(null);
  const [pending, startTransition] = useTransition();

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.memory.filter(
      (m) =>
        (scope === "all" || m.scope === scope) &&
        (status === "all" || (!m.tooGeneral && (status === "auto" ? m.confirmed : !m.confirmed))) &&
        (!q || m.merchantKey.includes(q) || (m.cleanPayee ?? "").toLowerCase().includes(q)),
    );
  }, [data.memory, query, scope, status]);

  const label = (id: string | null) => (id ? (data.categoryLabels[id] ?? "Unknown category") : "No category");

  function approve(m: Memory) {
    startTransition(async () => {
      const res = await callAction(() => updateMemoryAction({ id: m.id, cleanPayee: m.cleanPayee, categoryId: m.categoryId, confirmed: true }));
      if (res.ok) toast.success(`${m.cleanPayee ?? m.merchantKey} will be categorized automatically.`);
      else toast.error(res.error);
    });
  }

  function remove(m: Memory) {
    startTransition(async () => {
      const res = await callAction(() => deleteMemoryAction({ id: m.id }));
      if (res.ok) toast.success("Forgotten. Your next edit for this merchant starts fresh.");
      else toast.error(res.error);
    });
  }

  if (!data.memory.length) {
    return (
      <Empty className="border border-dashed border-hairline">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BrainCircuit />
          </EmptyMedia>
          <EmptyTitle>Nothing learned yet</EmptyTitle>
          <EmptyDescription>
            Each time someone sets a category on a transaction, Wyvern Money remembers that merchant. After {data.confirmThreshold} consistent edits (or one
            approval) it categorizes that merchant automatically.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="grid gap-4">
      <p className="max-w-3xl text-sm text-muted-foreground">
        What Wyvern Money learned from everyone’s edits. <span className="text-foreground">Auto-applies</span> entries categorize new transactions on their
        own; <span className="text-foreground">Suggests</span> entries fill in a category but leave the transaction in review. Your personal entries
        beat family ones and only you see them. A name that doesn’t say who was paid, like Check or Deposit, is never learned: make a rule for those.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search merchants…" aria-label="Search merchants" className="h-8 pl-8" />
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={scope} onValueChange={(v) => v && setScope(v as typeof scope)} aria-label="Scope">
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="family">Family</ToggleGroupItem>
          <ToggleGroupItem value="personal">Mine</ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup type="single" variant="outline" size="sm" value={status} onValueChange={(v) => v && setStatus(v as typeof status)} aria-label="Status">
          <ToggleGroupItem value="all">Any status</ToggleGroupItem>
          <ToggleGroupItem value="auto">Auto-applies</ToggleGroupItem>
          <ToggleGroupItem value="suggest">Suggests</ToggleGroupItem>
        </ToggleGroup>
        <span className="num ml-auto text-xs text-muted-foreground">
          {rows.length} of {data.memory.length}
        </span>
      </div>

      <div className="@container overflow-hidden rounded-xl border border-hairline">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Merchant</TableHead>
              <TableHead>Category</TableHead>
              <TableHead className="hidden @2xl:table-cell">Status</TableHead>
              <TableHead className="hidden @5xl:table-cell">Learned from</TableHead>
              <TableHead className="hidden text-right @2xl:table-cell">Transactions</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.slice(0, limit).map((m) => (
              <TableRow key={m.id}>
                <TableCell className="max-w-0 min-w-40">
                  <div className="flex items-center gap-1.5">
                    {m.scope === "family" ? (
                      <Users className="size-3.5 shrink-0 text-muted-foreground" aria-label="Family" />
                    ) : (
                      <UserRound className="size-3.5 shrink-0 text-networth" aria-label="Personal" />
                    )}
                    <span className="truncate font-medium">{m.cleanPayee ?? m.merchantKey}</span>
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">{m.merchantKey}</div>
                </TableCell>
                <TableCell className="max-w-48">
                  <span className={cn("block truncate", !m.categoryId && "text-muted-foreground")}>{label(m.categoryId)}</span>
                  <span className="text-[11px] text-muted-foreground @2xl:hidden">{statusLabel(m)}</span>
                </TableCell>
                <TableCell className="hidden @2xl:table-cell">
                  {m.tooGeneral ? (
                    <Badge variant="outline" className="h-5 text-[11px] font-normal text-muted-foreground" title="The name doesn’t say who was paid">
                      {statusLabel(m)}
                    </Badge>
                  ) : m.confirmed ? (
                    <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal">
                      <Check className="size-3" /> Auto-applies
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="h-5 text-[11px] font-normal">
                      Suggests · {m.confidence}/{data.confirmThreshold}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="hidden text-xs text-muted-foreground @5xl:table-cell">{SOURCE_LABEL[m.source]}</TableCell>
                <TableCell className="num hidden text-right @2xl:table-cell">{m.visibleTransactions}</TableCell>
                <TableCell>
                  {m.canEdit && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${m.cleanPayee ?? m.merchantKey}`} disabled={pending}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {!m.confirmed && m.categoryId && !m.tooGeneral && (
                          <DropdownMenuItem onSelect={() => approve(m)}>
                            <Check /> Approve — auto-apply
                          </DropdownMenuItem>
                        )}
                        {!m.tooGeneral && (
                          <>
                            <DropdownMenuItem onSelect={() => setEditing(m)}>
                              <Pencil /> Edit
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                          </>
                        )}
                        <DropdownMenuItem variant="destructive" onSelect={() => remove(m)}>
                          <Trash2 /> Forget
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!rows.length && <p className="p-6 text-center text-sm text-muted-foreground">No merchants match these filters.</p>}
      </div>
      {rows.length > limit && (
        <Button variant="outline" size="sm" className="justify-self-center" onClick={() => setLimit((l) => l + PAGE)}>
          Show more ({rows.length - limit} left)
        </Button>
      )}

      {editing && <MemoryDialog key={editing.id} memory={editing} data={data} onClose={() => setEditing(null)} />}
    </div>
  );
}

function MemoryDialog({ memory, data, onClose }: { memory: Memory; data: LearningPageData; onClose: () => void }) {
  const [payee, setPayee] = useState(memory.cleanPayee ?? "");
  const [categoryId, setCategoryId] = useState(memory.categoryId);
  const [confirmed, setConfirmed] = useState(memory.confirmed);
  const [saving, startSave] = useTransition();
  const options = memory.scope === "family" ? data.categoryOptions.filter((o) => o.scope === "family") : data.categoryOptions;
  const categoryName = categoryId ? (data.categoryLabels[categoryId] ?? "Category") : null;

  function save() {
    startSave(async () => {
      const res = await callAction(() => updateMemoryAction({ id: memory.id, cleanPayee: payee.trim() || null, categoryId, confirmed: confirmed && !!categoryId }));
      if (res.ok) {
        toast.success("Saved.");
        onClose();
      } else toast.error(res.error);
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{memory.scope === "family" ? "Family" : "Personal"} memory</DialogTitle>
          <DialogDescription className="font-mono text-xs">{memory.merchantKey}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="mem-payee">Clean payee name</Label>
            <Input id="mem-payee" value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="Keep the bank's text" maxLength={120} />
          </div>
          <div className="grid gap-1.5">
            <Label>Category</Label>
            <CategoryPicker options={options} value={categoryId} onChange={setCategoryId} noneLabel="No category (payee only)">
              <Button variant="outline" className="justify-between font-normal">
                <span className={cn("truncate", !categoryName && "text-muted-foreground")}>{categoryName ?? "No category (payee only)"}</span>
                <ChevronDown className="opacity-50" />
              </Button>
            </CategoryPicker>
            {memory.scope === "family" && <p className="text-xs text-muted-foreground">Family memory can only use family categories.</p>}
          </div>
          <label className="flex items-start justify-between gap-4 text-sm">
            <span>
              Auto-apply
              <span className="block text-xs text-muted-foreground">Off: new transactions get this category as a suggestion and stay in review.</span>
            </span>
            <Switch checked={confirmed && !!categoryId} disabled={!categoryId} onCheckedChange={setConfirmed} />
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Spinner />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
