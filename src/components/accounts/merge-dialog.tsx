"use client";

import { Merge, TriangleAlert } from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { mergeAccountsAction } from "@/lib/actions/accounts";
import { callAction } from "@/lib/call-action";
import type { AccountView } from "@/lib/data/accounts";
import { formatRelativeTime } from "@/lib/dates";
import { balancesDisagree } from "@/lib/finance/duplicates";
import { PROVIDER_META } from "@/lib/providers/meta";
import { cn } from "@/lib/utils";

const time = (a: AccountView) => (a.balanceUpdatedAt ? new Date(a.balanceUpdatedAt).getTime() : 0);

/** Show a filter box above this many accounts. */
const FILTER_FROM = 8;

/**
 * Pre-selected accounts first, then likelier copies (same account type, then same institution),
 * then the rest by name. Fixed when the dialog opens, so rows don't jump while ticking boxes.
 */
function orderOptions(options: AccountView[], initial: string[]): AccountView[] {
  const picked = options.filter((a) => initial.includes(a.id));
  const classes = new Set(picked.map((a) => a.accountClass));
  const institutions = new Set(picked.map((a) => (a.institutionName ?? "").toLowerCase().split(/\s+/)[0]).filter(Boolean));
  const rank = (a: AccountView) =>
    initial.includes(a.id) ? 0 : classes.has(a.accountClass) ? (institutions.has((a.institutionName ?? "").toLowerCase().split(/\s+/)[0]) ? 1 : 2) : 3;
  return [...options].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/**
 * Merge duplicate feeds of one real account. `options` are the accounts that may take part (mine,
 * synced, same side and currency); `initial` are pre-selected. The one kept defaults to the account
 * whose balance is most recent.
 */
export function MergeDialog({
  options,
  initial,
  open,
  onOpenChange,
}: {
  options: AccountView[];
  initial: string[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [selected, setSelected] = useState<string[]>(initial);
  const [filter, setFilter] = useState("");
  const ordered = useMemo(() => orderOptions(options, initial), [options, initial]);
  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? ordered.filter(
        (a) =>
          selected.includes(a.id) ||
          [a.name, a.institutionName, a.mask, PROVIDER_META[a.provider].name].some((s) => s?.toLowerCase().includes(needle)),
      )
    : ordered;
  const chosen = useMemo(() => options.filter((a) => selected.includes(a.id)), [options, selected]);
  const freshest = useMemo(() => [...chosen].sort((a, b) => time(b) - time(a))[0]?.id ?? "", [chosen]);
  const [keep, setKeep] = useState<string>("");
  const keepId = chosen.some((a) => a.id === keep) ? keep : freshest;
  const [pending, startTransition] = useTransition();
  const kept = chosen.find((a) => a.id === keepId);
  const differ = balancesDisagree(chosen);

  function submit() {
    startTransition(async () => {
      const res = await callAction(() => mergeAccountsAction({ keepId, mergeIds: selected.filter((id) => id !== keepId) }));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const { matched, moved, otherName, apart } = res.data;
      const notes = [
        otherName ? `${otherName} of those in both ${otherName === 1 ? "has" : "have"} different names on the same day: its History shows the other name.` : "",
        apart ? `${apart} ${apart === 1 ? "was" : "were"} kept beside one of the same amount a few days away with a different name. If both are one purchase, exclude one.` : "",
      ].filter(Boolean);
      toast.success(
        `Merged into ${kept?.name ?? "the kept account"}: ${matched} ${matched === 1 ? "transaction was" : "transactions were"} in both, ${moved} moved over.`,
        notes.length ? { description: notes.join(" "), duration: 15_000 } : undefined,
      );
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* With many accounts only the list scrolls, so the buttons stay in view; the cap is a backstop. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Merge duplicate accounts</DialogTitle>
          <DialogDescription>
            For one real account that comes in through more than one connection. Pick the copies, then the one to
            show. The others stay connected in the background, so if one connection stops updating, the account keeps
            the newest balance and transactions from the others.
          </DialogDescription>
        </DialogHeader>

        {options.length > FILTER_FROM && (
          <Input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by name, institution or last 4"
            aria-label="Filter accounts"
            autoComplete="off"
          />
        )}

        <RadioGroup
          value={keepId}
          onValueChange={setKeep}
          // grid-cols-1 = minmax(0, 1fr): a long account name truncates instead of widening every row
          // past the list (which hid the "Show" radio label and added a sideways scrollbar).
          className="-mx-1 max-h-[min(45dvh,26rem)] w-auto grid-cols-1 gap-2 overflow-y-auto px-1 py-0.5"
        >
          {visible.length === 0 && <p className="py-2 text-xs text-muted-foreground">No account matches “{filter}”.</p>}
          {visible.map((a) => {
            const on = selected.includes(a.id);
            return (
              <div
                key={a.id}
                className={cn(
                  "flex items-center gap-3 rounded-lg border border-hairline p-3",
                  on && a.id === keepId && "border-networth/50 bg-networth/5",
                )}
              >
                <Checkbox
                  checked={on}
                  aria-label={`Include ${a.name}`}
                  onCheckedChange={(v) => setSelected((ids) => (v ? [...ids, a.id] : ids.filter((x) => x !== a.id)))}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{a.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {[PROVIDER_META[a.provider].name, a.institutionName, a.mask && `···· ${a.mask}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <div className="text-right">
                  <Money cents={a.currentBalanceCents} currency={a.currency} tone="balance" className="text-sm" />
                  <div className="text-[11px] text-muted-foreground" suppressHydrationWarning>
                    {a.balanceUpdatedAt ? formatRelativeTime(new Date(a.balanceUpdatedAt)) : "—"}
                  </div>
                </div>
                <label className={cn("flex items-center gap-1.5 text-xs", !on && "invisible")}>
                  <RadioGroupItem value={a.id} disabled={!on} aria-label={`Keep ${a.name}`} />
                  Show
                </label>
              </div>
            );
          })}
        </RadioGroup>

        {differ && (
          <p className="flex gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs text-warning" role="alert">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>
              These show different balances, reported within a day of each other, so they may be different accounts.
              A merge keeps one balance and the others stop counting in net worth. Only merge copies of the same account.
            </span>
          </p>
        )}

        <p className="text-xs text-muted-foreground">
          Transactions found in more than one copy are kept once, with your categories and notes. The rest move to{" "}
          <span className="font-medium text-foreground">{kept?.name ?? "the account you show"}</span>, which also keeps its
          sharing and settings. You can unmerge a copy later from that account&apos;s row.
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={pending || chosen.length < 2 || !keepId}>
            {pending ? <Spinner /> : <Merge />} Merge {chosen.length > 1 ? chosen.length : ""} accounts
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
