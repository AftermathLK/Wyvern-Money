"use client";

import { Bookmark, Hash, Landmark, RotateCcw, Save, Store, Tags, Target, Trash2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { deleteReportAction, saveReportAction } from "@/lib/actions/reports";
import { callAction } from "@/lib/call-action";
import type { CustomChoices } from "@/lib/data/report-pages";
import {
  CUSTOM_GROUP_LABELS,
  CUSTOM_GROUPS,
  CUSTOM_PERIODS,
  DEFAULT_CUSTOM,
  encodeCustomDefinition,
  hasFilters,
  type CustomDefinition,
  type WatchTarget,
} from "@/lib/finance/custom-report";
import { PERIOD_LABELS, VIEW_LABELS, type FlowView } from "@/lib/finance/reports";
import { formatCents, parseMoneyToCents } from "@/lib/money";
import { useSaveOnce } from "@/lib/use-save-once";
import { FilterPicker } from "./filter-picker";

export interface SavedReportOption {
  id: string;
  name: string;
  scope: "family" | "personal";
  watching: boolean;
}

const VIEWS: FlowView[] = ["spending", "income", "savings"];

/**
 * The custom report's controls: which saved report (or a new one), what to measure, the period, the grouping and
 * the four filters. Everything lives in the address (`?r=` the definition, `?report=` the saved one), so a report
 * can be bookmarked; Save keeps it in the household's list.
 */
export function CustomReportBuilder({
  def,
  choices,
  saved,
  savedList,
  dirty,
  runScopeLabel,
}: {
  def: CustomDefinition;
  choices: CustomChoices;
  saved: { id: string; name: string; scope: "family" | "personal"; target: WatchTarget | null } | null;
  savedList: SavedReportOption[];
  dirty: boolean;
  runScopeLabel: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [dialog, setDialog] = useState<"new" | "edit" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  function go(params: URLSearchParams) {
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  function set(patch: Partial<CustomDefinition>) {
    const params = new URLSearchParams(searchParams.toString());
    const next = { ...def, ...patch };
    params.delete("drill");
    if (!saved && encodeCustomDefinition(next) === encodeCustomDefinition(DEFAULT_CUSTOM)) params.delete("r");
    else params.set("r", encodeCustomDefinition(next));
    go(params);
  }

  function open(id: string) {
    const params = new URLSearchParams();
    if (id !== "new") params.set("report", id);
    go(params);
  }

  function remove() {
    if (!saved) return;
    startTransition(async () => {
      const res = await callAction(() => deleteReportAction({ id: saved.id }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Deleted “${saved.name}”.`);
      setConfirmDelete(false);
      router.push(pathname);
    });
  }

  const family = savedList.filter((r) => r.scope === "family");
  const personal = savedList.filter((r) => r.scope === "personal");

  return (
    <div className="mb-4 grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={saved?.id ?? "new"} onValueChange={open}>
          <SelectTrigger size="sm" className="min-w-48 max-w-72" aria-label="Saved report">
            <Bookmark />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="new">New report</SelectItem>
            {family.length > 0 && (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>Family</SelectLabel>
                  {family.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                      {r.watching && <Target className="text-muted-foreground" aria-label="watchlist" />}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </>
            )}
            {personal.length > 0 && (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>Personal</SelectLabel>
                  {personal.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                      {r.watching && <Target className="text-muted-foreground" aria-label="watchlist" />}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </>
            )}
          </SelectContent>
        </Select>
        {saved ? (
          <>
            <Button size="sm" variant={dirty ? "default" : "outline"} onClick={() => setDialog("edit")}>
              <Save /> {dirty ? "Save changes" : "Edit"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog("new")}>
              Save as new
            </Button>
            {dirty && (
              <Button size="sm" variant="ghost" onClick={() => open(saved.id)}>
                <RotateCcw /> Undo changes
              </Button>
            )}
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setConfirmDelete(true)} aria-label="Delete this report">
              <Trash2 />
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setDialog("new")}>
            <Save /> Save
          </Button>
        )}
        {pending && <Spinner className="size-4 text-muted-foreground" aria-label="Loading" />}
        <span className="ml-auto text-xs text-muted-foreground">{runScopeLabel}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" size="sm" variant="outline" value={def.view} onValueChange={(v) => v && set({ view: v as FlowView })} aria-label="What to add up">
          {VIEWS.map((v) => (
            <ToggleGroupItem key={v} value={v} className="px-3">
              {VIEW_LABELS[v]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Select value={def.period} onValueChange={(v) => set({ period: v as CustomDefinition["period"] })}>
          <SelectTrigger size="sm" aria-label="Period" className="min-w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CUSTOM_PERIODS.map((p) => (
              <SelectItem key={p} value={p}>
                {PERIOD_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={def.groupBy} onValueChange={(v) => set({ groupBy: v as CustomDefinition["groupBy"] })}>
          <SelectTrigger size="sm" aria-label="Group by" className="min-w-40">
            <span className="text-muted-foreground">By</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CUSTOM_GROUPS.map((g) => (
              <SelectItem key={g} value={g}>
                {CUSTOM_GROUP_LABELS[g]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <FilterPicker label="Accounts" icon={<Landmark />} noun={["account", "accounts"]} choices={choices.accounts} value={def.accounts} onChange={(v) => set({ accounts: v })} />
        <FilterPicker label="Categories" icon={<Tags />} noun={["category", "categories"]} choices={choices.categories} value={def.categories} onChange={(v) => set({ categories: v })} />
        <FilterPicker label="Merchants" icon={<Store />} noun={["merchant", "merchants"]} choices={choices.merchants} value={def.merchants} onChange={(v) => set({ merchants: v })} />
        <FilterPicker label="Tags" icon={<Hash />} noun={["tag", "tags"]} choices={choices.tags} value={def.tags} onChange={(v) => set({ tags: v })} />
        {hasFilters(def) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => set({ accounts: DEFAULT_CUSTOM.accounts, categories: DEFAULT_CUSTOM.categories, merchants: DEFAULT_CUSTOM.merchants, tags: DEFAULT_CUSTOM.tags })}
          >
            Clear filters
          </Button>
        )}
      </div>

      {dialog && (
        <SaveReportDialog
          mode={dialog}
          def={def}
          saved={saved}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            router.push(`${pathname}?report=${id}`);
          }}
        />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{saved?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {saved?.scope === "family" ? "It goes for everyone in the household. " : ""}Transactions and categories aren&apos;t touched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove} disabled={pending}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SaveReportDialog({
  mode,
  def,
  saved,
  onClose,
  onSaved,
}: {
  mode: "new" | "edit";
  def: CustomDefinition;
  saved: { id: string; name: string; scope: "family" | "personal"; target: WatchTarget | null } | null;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const editing = mode === "edit" && saved;
  const [name, setName] = useState(editing ? saved.name : saved ? `${saved.name} (copy)` : "");
  const [scope, setScope] = useState<"family" | "personal">(editing ? saved.scope : "personal");
  const start = editing ? saved.target : null;
  const [watch, setWatch] = useState(start !== null);
  const [direction, setDirection] = useState<WatchTarget["direction"]>(start?.direction ?? (def.view === "spending" ? "under" : "reach"));
  const [amount, setAmount] = useState(start ? formatCents(start.cents, { hideCents: start.cents % 100 === 0 }).replace(/[^0-9.,]/g, "") : "");
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    let target: WatchTarget | null = null;
    if (watch) {
      const cents = parseMoneyToCents(amount);
      if (cents === null || cents <= 0) return void toast.error("Type the target as an amount above zero.");
      target = { cents, direction };
    }
    startTransition(async () => {
      const res = await saveOnce((saveId) => saveReportAction({ id: editing ? saved.id : null, name, scope, definition: def, target }, saveId));
      if (!res.ok) return void toast.error(res.error);
      toast.success(editing ? "Saved." : `Saved “${name.trim()}”.`);
      onSaved(res.data.id);
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{editing ? "Save this report" : "Save as a report"}</DialogTitle>
            <DialogDescription>It keeps the filters, what it adds up, the grouping and the period.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="report-name">Name</Label>
            <Input id="report-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Dining out this month" autoFocus />
          </div>
          {!editing && (
            <div className="grid gap-1.5">
              <Label>Who sees it</Label>
              <ToggleGroup type="single" variant="outline" size="sm" value={scope} onValueChange={(v) => v && setScope(v as "family" | "personal")} className="justify-start">
                <ToggleGroupItem value="personal" className="px-3">
                  Just me
                </ToggleGroupItem>
                <ToggleGroupItem value="family" className="px-3">
                  The household
                </ToggleGroupItem>
              </ToggleGroup>
              <p className="text-xs text-muted-foreground">
                {scope === "family"
                  ? "Everyone can open and change it. It reads only shared accounts and family categories."
                  : "Only you see it. It reads the accounts of the view you're in now."}
              </p>
            </div>
          )}
          <div className="grid gap-2 rounded-lg border border-hairline p-3">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox checked={watch} onCheckedChange={(v) => setWatch(v === true)} />
              Watch it against a target
            </label>
            {watch && (
              <div className="flex flex-wrap items-center gap-2">
                <Select value={direction} onValueChange={(v) => setDirection(v as WatchTarget["direction"])}>
                  <SelectTrigger size="sm" className="w-36" aria-label="Kind of target">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="under">Stay under</SelectItem>
                    <SelectItem value="reach">Reach</SelectItem>
                  </SelectContent>
                </Select>
                <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="400.00" className="num h-8 w-28" aria-label="Target amount" />
                <span className="text-xs text-muted-foreground">for {PERIOD_LABELS[def.period].toLowerCase()}</span>
              </div>
            )}
            <p className="text-xs text-muted-foreground">A report with a target shows on Overview as a watchlist.</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
