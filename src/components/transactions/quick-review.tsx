"use client";

import { ArrowLeft, ArrowLeftRight, ArrowRight, Ban, Check, ChevronDown, CircleCheck, List, NotebookPen, Paperclip, Scissors, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Kbd } from "@/components/ui/kbd";
import { Progress } from "@/components/ui/progress";
import {
  loadTransactionRowsAction,
  markReviewedAction,
  restoreReviewStateAction,
  setExcludedAction,
  setTransferAction,
  updateTransactionAction,
  type ReviewState,
} from "@/lib/actions/transactions";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { TransactionsPageData } from "@/lib/data/transactions";
import type { SplitShares } from "@/lib/db/schema/types";
import { dayLabel, type ISODate } from "@/lib/dates";
import { SCOPE_LABELS, type Scope } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { CategoryPicker } from "./category-picker";
import type { SplitMember } from "./household-split-dialog";
import {
  dialogRowIds,
  mergeReloaded,
  newerRow,
  nextWaiting,
  queueIds,
  reloadIds,
  reportedVersion,
  reviewable,
  reviewStateOf,
  stepsAfterFailed,
  suggestionSource,
  withOpenSteps,
  type OpenStep,
} from "./review-queue";
import { RowActions } from "./row-actions";
import type { DialogState, Row } from "./rows";
import { TransactionDialogs } from "./transaction-dialogs";

/** How far a card must be dragged on a touch screen to count as a swipe. */
const SWIPE_PX = 80;

interface Step {
  id: string;
  before: ReviewState;
  label: string;
  /** The step settled the row (it left the waiting list); undoing puts it back. */
  resolves: boolean;
}

type Result = { ok: true; data: unknown } | { ok: false; error: string };

function without(o: Record<string, string>, key: string): Record<string, string> {
  const next = { ...o };
  delete next[key];
  return next;
}

/**
 * Quick review: the transactions waiting for review, one at a time. Keys on a computer, swipes on a
 * phone, the same actions as the table, and an undo for every step taken here.
 */
export function QuickReview({
  data,
  members,
  householdDefault,
  scope,
  today,
}: {
  data: TransactionsPageData;
  members: SplitMember[];
  householdDefault: SplitShares;
  scope: Scope;
  today: ISODate;
}) {
  const accountById = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data.accounts]);
  const rows: Row[] = useMemo(
    () =>
      data.transactions.map((t) => {
        const acct = accountById.get(t.accountId);
        return { ...t, accountName: acct?.name ?? "—", editable: !!acct && acct.accessLevel !== "viewer" };
      }),
    [data.transactions, accountById],
  );
  const fresh = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  // The walk keeps the order it started with; rows that leave the data (reviewed) stay as they were last seen.
  const [order] = useState<string[]>(() => rows.filter(reviewable).map((r) => r.id));
  const [seen, setSeen] = useState<Map<string, Row>>(() => new Map(rows.map((r) => [r.id, r])));
  const ids = useMemo(() => queueIds(order, rows), [order, rows]);
  const [pos, setPos] = useState(0);
  const [outcome, setOutcome] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<Step[]>([]);
  const [open, setOpen] = useState<OpenStep<Step>[]>([]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // The finger on the card: the live distance in a ref (moves come faster than renders), the drawn one in state.
  const dragRef = useRef<{ pointerId: number; startX: number; dx: number } | null>(null);
  const [dragDx, setDragDx] = useState<number | null>(null);
  const [, startTransition] = useTransition();

  const isWaiting = (id: string, done: Record<string, string> = outcome) => !done[id] && !!fresh.get(id)?.needsReview;
  const remaining = ids.filter((id) => isWaiting(id)).length;
  const viewOnly = rows.filter((r) => r.needsReview && !r.editable).length;
  const id = ids[pos] as string | undefined;
  const stored = id ? newerRow(fresh.get(id), seen.get(id)) : undefined;
  const row = stored && withOpenSteps(stored, open);
  // What the dialogs read a row from: the newer copy of each (a settled row is only in `seen`).
  const known = useMemo(() => {
    const out = new Map(fresh);
    for (const [k, v] of seen) out.set(k, newerRow(fresh.get(k), v)!);
    return [...out.values()];
  }, [fresh, seen]);
  const done = !!id && !isWaiting(id);
  const lastStep = history.at(-1);

  function remember(r: Row) {
    setSeen((m) => new Map(m).set(r.id, newerRow(m.get(r.id), r)!));
  }

  /** What a step changed, with the version the server gave the row, so the next dialog sends that one. */
  function settle(r: Row, changes: Partial<Row>, data: unknown) {
    const version = reportedVersion(data, r.id);
    setSeen((m) => {
      const cur = m.get(r.id) ?? r;
      return new Map(m).set(r.id, { ...cur, ...changes, ...(version !== null ? { version } : {}) });
    });
  }

  /**
   * Reads the rows a dialog or a menu action touched again, always: this closure's server list is the one from before
   * the action's revalidation, so a row still in it may leave it next render with its old version.
   */
  function reload(rowIds: string[]) {
    const wanted = reloadIds(rowIds);
    if (!wanted.length) return;
    startTransition(async () => {
      const res = await callAction(() => loadTransactionRowsAction({ ids: wanted }), NO_ANSWER_READ);
      if (!res.ok) return;
      setSeen((m) =>
        mergeReloaded(
          m,
          res.data.map((t) => {
            const acct = accountById.get(t.accountId);
            return { ...t, accountName: acct?.name ?? m.get(t.id)?.accountName ?? "—", editable: !!acct && acct.accessLevel !== "viewer" };
          }),
        ),
      );
    });
  }

  /** Runs one step on the current row; a settling step moves on to the next waiting row at once. */
  function step(r: Row, label: string, resolves: boolean, changes: Partial<Row>, fn: () => Promise<Result>) {
    const s: Step = { id: r.id, before: reviewStateOf(r), label, resolves };
    if (stored) remember(stored);
    setHistory((h) => [...h, s]);
    setOpen((o) => [...o, { step: s, changes }]);
    if (resolves) {
      const next = { ...outcome, [r.id]: label };
      setOutcome(next);
      setPos(nextWaiting(ids, pos + 1, (x) => isWaiting(x, next)));
    }
    startTransition(async () => {
      const res = await callAction(fn);
      setOpen((o) => o.filter((x) => x.step !== s));
      if (res.ok) {
        settle(r, changes, res.data);
        return;
      }
      toast.error(res.error);
      setHistory((h) => stepsAfterFailed(h, s, changes));
      if (resolves) setOutcome((o) => without(o, r.id));
    });
  }

  function accept() {
    if (!row || done || !row.editable) return;
    const label = row.isSplit
      ? "Accepted the split"
      : row.isTransfer
        ? "Accepted as a transfer"
        : row.categoryId
          ? `Accepted as ${data.categoryLabels[row.categoryId] ?? "its category"}`
          : "Accepted with no category";
    step(row, label, true, { needsReview: false }, () => markReviewedAction({ ids: [row.id] }));
  }
  function pickCategory(categoryId: string | null) {
    if (!row || row.isSplit) return;
    const name = categoryId ? (data.categoryLabels[categoryId] ?? "Category") : "Uncategorized";
    const changes: Partial<Row> = { categoryId, categorizedBy: categoryId ? "user" : "none", needsReview: false };
    step(row, `Category: ${name}`, true, changes, () => updateTransactionAction({ id: row.id, categoryId }));
  }
  function toggleTransfer() {
    if (!row || !row.editable) return;
    if (row.hasTransferPair) {
      toast.info("This one is linked to the other side of a transfer. Use its menu to unlink it.");
      return;
    }
    const to = !row.isTransfer;
    step(row, to ? "Marked as a transfer" : "Not a transfer", true, { isTransfer: to, transferUserSet: true, needsReview: false }, () =>
      setTransferAction({ id: row.id, isTransfer: to }),
    );
  }
  function toggleExcluded() {
    if (!row || !row.editable) return;
    const to = !row.isExcluded;
    step(row, to ? "Excluded from totals" : "Counted in totals", false, { isExcluded: to }, () => setExcludedAction({ ids: [row.id], isExcluded: to }));
  }
  function skip() {
    if (pos >= ids.length) return;
    setPos(nextWaiting(ids, pos + 1, (x) => isWaiting(x)));
  }
  function back() {
    setPos((p) => Math.max(0, Math.min(p, ids.length) - 1));
  }
  function undo() {
    const s = lastStep;
    if (!s) return;
    const index = history.length - 1;
    setHistory((h) => h.slice(0, -1));
    if (s.resolves) setOutcome((o) => without(o, s.id));
    const at = ids.indexOf(s.id);
    if (at >= 0) setPos(at);
    startTransition(async () => {
      const res = await callAction(() => restoreReviewStateAction({ id: s.id, state: s.before }));
      if (!res.ok) {
        toast.error(res.error);
        // Not undone, so it is settled as before. Without an answer it can be tried again; a refusal (split or linked since)
        // would only be refused again and keep the steps before it from being undone.
        if (s.resolves) setOutcome((o) => ({ ...o, [s.id]: s.label }));
        if (res.lost) setHistory((h) => [...h.slice(0, index), s, ...h.slice(index)]);
      } else {
        const r = seen.get(s.id) ?? fresh.get(s.id);
        if (r) settle(r, s.before as Partial<Row>, res.data);
        toast.success(`Undone: ${s.label.charAt(0).toLowerCase()}${s.label.slice(1)}.`);
      }
    });
  }

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (dialog || pickerOpen || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "z") {
      e.preventDefault();
      undo();
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    // A focused button or link already acts on Enter and Space.
    if ((k === "enter" || k === " ") && t && /^(BUTTON|A)$/.test(t.tagName)) return;
    const act: Record<string, () => void> = {
      enter: accept,
      a: accept,
      c: () => row && !done && row.editable && !row.isSplit && !row.isTransfer && setPickerOpen(true),
      s: skip,
      j: skip,
      arrowright: skip,
      k: back,
      arrowleft: back,
      u: undo,
      t: toggleTransfer,
      e: toggleExcluded,
    };
    const fn = act[k];
    if (!fn) return;
    e.preventDefault();
    fn();
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const walked = ids.length - remaining;
  const header = (
    <PageHeader
      title="Quick review"
      description={`${SCOPE_LABELS[scope]} · ${remaining === 0 ? "nothing waiting" : `${remaining} waiting`}`}
      actions={
        <>
          <Button size="sm" variant="outline" onClick={undo} disabled={!lastStep} title={lastStep ? `Undo: ${lastStep.label}` : undefined}>
            <Undo2 /> Undo
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <Link href="/transactions">
              <List /> Back to the list
            </Link>
          </Button>
        </>
      }
    />
  );

  return (
    <>
      {header}
      <div className="mx-auto grid w-full max-w-xl grid-cols-1 gap-3">
        {ids.length > 0 && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Progress value={(walked / ids.length) * 100} className="h-1.5 flex-1" aria-label="Reviewed so far" />
            <span className="num shrink-0">
              {Math.min(pos + 1, ids.length)} of {ids.length}
            </span>
          </div>
        )}

        {!row || pos >= ids.length ? (
          <Card className="items-center gap-3 border-hairline px-6 py-10 text-center">
            <CircleCheck className="size-8 text-positive" />
            {remaining === 0 ? (
              <>
                <p className="text-base font-medium">{ids.length ? "All caught up." : "Nothing is waiting for review."}</p>
                {Object.keys(outcome).length > 0 && (
                  <p className="text-sm text-muted-foreground">
                    You reviewed {Object.keys(outcome).length} here. Undo still works for each, newest first.
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="text-base font-medium">
                  {remaining} you skipped {remaining === 1 ? "is" : "are"} still waiting.
                </p>
                <Button size="sm" onClick={() => setPos(nextWaiting(ids, 0, (x) => isWaiting(x)))}>
                  Go through {remaining === 1 ? "it" : "them"} again
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" asChild>
              <Link href="/transactions">Back to transactions</Link>
            </Button>
          </Card>
        ) : (
          <div className="relative">
            {dragDx !== null && Math.abs(dragDx) > 12 && (
              <div
                aria-hidden
                className={cn(
                  "absolute inset-0 flex items-center rounded-xl px-6 text-sm font-medium",
                  dragDx > 0 ? "justify-start bg-positive/15 text-positive" : "justify-end bg-muted text-muted-foreground",
                )}
              >
                {dragDx > 0 ? (done ? "" : "Accept") : done ? "Next" : "Skip"}
              </div>
            )}
            <Card
              className={cn("relative gap-4 border-hairline px-5 py-5 transition-transform", dragDx !== null && "transition-none", done && "opacity-80")}
              style={{ transform: dragDx !== null ? `translateX(${dragDx}px) rotate(${dragDx / 50}deg)` : undefined, touchAction: "pan-y" }}
              onPointerDown={(e) => {
                if (e.pointerType === "mouse" || (e.target as HTMLElement).closest("button, a, input, [role='button']")) return;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Not a live pointer (nothing to capture): the swipe still works while it stays on the card.
                }
                dragRef.current = { pointerId: e.pointerId, startX: e.clientX, dx: 0 };
                setDragDx(0);
              }}
              onPointerMove={(e) => {
                const d = dragRef.current;
                if (!d || e.pointerId !== d.pointerId) return;
                d.dx = e.clientX - d.startX;
                setDragDx(d.dx);
              }}
              onPointerUp={(e) => {
                const d = dragRef.current;
                if (!d || e.pointerId !== d.pointerId) return;
                dragRef.current = null;
                setDragDx(null);
                if (d.dx > SWIPE_PX) accept();
                else if (d.dx < -SWIPE_PX) skip();
              }}
              onPointerCancel={() => {
                dragRef.current = null;
                setDragDx(null);
              }}
            >
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">
                  {dayLabel(row.date, true)} · {row.accountName}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {row.status === "pending" && <Badge variant="outline">Pending</Badge>}
                  {row.isExcluded && (
                    <Badge variant="outline" className="gap-1">
                      <Ban className="size-3" /> Excluded
                    </Badge>
                  )}
                </span>
              </div>

              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-lg font-semibold">{row.payee}</h2>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">{row.rawDescription}</p>
                </div>
                <Money
                  cents={row.amountCents}
                  currency={row.currency}
                  tone={row.isTransfer || row.isExcluded ? "plain" : "flow"}
                  className="shrink-0 text-2xl font-semibold"
                />
              </div>

              {!done && (
                <div className="grid gap-1.5">
                  <span className="text-xs text-muted-foreground">{suggestionSource(row)}</span>
                  {row.isSplit ? (
                    <div className="grid gap-1 rounded-md border border-hairline p-2.5">
                      {row.splits.map((s) => (
                        <div key={s.id} className="flex items-center justify-between gap-2 text-sm">
                          <span className="truncate">{s.categoryId ? (data.categoryLabels[s.categoryId] ?? "Category") : "Uncategorized"}</span>
                          <Money cents={s.amountCents} currency={row.currency} className="shrink-0" />
                        </div>
                      ))}
                      {row.editable && (
                        <Button variant="ghost" size="xs" className="justify-self-start" onClick={() => openDialog({ kind: "split", tx: row })}>
                          <Scissors /> Edit split…
                        </Button>
                      )}
                    </div>
                  ) : row.isTransfer ? (
                    <div className="flex items-center gap-2 rounded-md border border-hairline px-3 py-2 text-sm">
                      <ArrowLeftRight className="size-4 text-muted-foreground" />
                      {row.transferPartner ? `Transfer · ${row.transferPartner.accountName}` : "Transfer, not linked to the other side"}
                    </div>
                  ) : (
                    <CategoryPicker
                      options={data.categoryOptions}
                      value={row.categoryId}
                      disabled={!row.editable}
                      open={pickerOpen}
                      onOpenChange={setPickerOpen}
                      onChange={pickCategory}
                    >
                      <Button
                        variant="outline"
                        className={cn("h-10 justify-between text-base font-normal", !row.categoryId && "border-warning/40 text-warning")}
                        aria-keyshortcuts="C"
                      >
                        <span className="truncate">{row.categoryId ? (data.categoryLabels[row.categoryId] ?? "Category") : "Pick a category"}</span>
                        <ChevronDown className="opacity-50" />
                      </Button>
                    </CategoryPicker>
                  )}
                </div>
              )}

              {(row.notes || row.receipts.length > 0 || row.tags.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {row.notes && (
                    <span className="flex min-w-0 items-center gap-1">
                      <NotebookPen className="size-3 shrink-0" />
                      <span className="truncate">{row.notes}</span>
                    </span>
                  )}
                  {row.receipts.length > 0 && (
                    <span className="flex items-center gap-1">
                      <Paperclip className="size-3" /> {row.receipts.length === 1 ? "1 receipt" : `${row.receipts.length} receipts`}
                    </span>
                  )}
                  {row.tags.map((t) => (
                    <span key={t} className="rounded bg-muted px-1 text-[10px]">
                      #{t}
                    </span>
                  ))}
                </div>
              )}

              {done && (
                <div className="flex items-center gap-2 rounded-md bg-positive/10 px-3 py-2 text-sm text-positive">
                  <Check className="size-4" />
                  <span className="min-w-0 flex-1 truncate">{outcome[row.id] ?? "Reviewed"}</span>
                  {lastStep?.id === row.id && (
                    <Button size="xs" variant="ghost" onClick={undo}>
                      <Undo2 /> Undo
                    </Button>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2">
                <Button variant="outline" size="icon" onClick={back} disabled={pos === 0} aria-label="Back" aria-keyshortcuts="ArrowLeft K">
                  <ArrowLeft />
                </Button>
                <Button variant="outline" className="flex-1" onClick={skip} aria-keyshortcuts="S ArrowRight J">
                  {done ? "Next" : "Skip"} <ArrowRight />
                </Button>
                {!done && row.editable && (
                  <Button className="flex-1" onClick={accept} aria-keyshortcuts="Enter A">
                    <Check /> Accept
                  </Button>
                )}
                <RowActions row={row} onDialog={openDialog} onChanged={() => reload([row.id])} />
              </div>
              {!row.editable && <p className="text-xs text-muted-foreground">You can only view this account, so this one stays as it is.</p>}
            </Card>
          </div>
        )}

        <p className="hidden flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground pointer-fine:flex">
          <span>
            <Kbd>Enter</Kbd> accept
          </span>
          <span>
            <Kbd>C</Kbd> category
          </span>
          <span>
            <Kbd>S</Kbd> / <Kbd>→</Kbd> skip
          </span>
          <span>
            <Kbd>←</Kbd> back
          </span>
          <span>
            <Kbd>T</Kbd> transfer
          </span>
          <span>
            <Kbd>E</Kbd> exclude
          </span>
          <span>
            <Kbd>U</Kbd> undo
          </span>
        </p>
        <p className="hidden text-center text-xs text-muted-foreground pointer-coarse:block">Swipe right to accept, left to skip.</p>
        {(data.truncated || viewOnly > 0) && (
          <p className="text-center text-xs text-muted-foreground">
            {data.truncated && "These are the 500 newest waiting; older ones join as these clear. "}
            {viewOnly > 0 && `${viewOnly} more wait${viewOnly === 1 ? "s" : ""} in accounts you can only view.`}
          </p>
        )}
      </div>

      <TransactionDialogs
        dialog={dialog}
        onClose={() => {
          reload(dialogRowIds(dialog));
          setDialog(null);
        }}
        data={data}
        rows={known}
        members={members}
        householdDefault={householdDefault}
        today={today}
        shownMonth={null}
      />
    </>
  );

  function openDialog(d: DialogState) {
    if (row) remember(row);
    setDialog(d);
  }
}
