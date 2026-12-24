"use client";

import { FileText, Paperclip, Pencil, Plus, ScanText, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { onEnter } from "@/components/common/on-enter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { deleteCollectionCostAction, detachCollectionReceiptAction, saveCollectionCostAction } from "@/lib/actions/collections";
import { callAction } from "@/lib/call-action";
import type { CollectionItemView, CostLineView } from "@/lib/data/collections";
import { formatDateShort } from "@/lib/dates";
import { checkDay, COLLECTION_LIMITS, CollectionInputError, parseItemMoney, type CostKind } from "@/lib/finance/collections";
import { readReceipt, ReceiptReadError } from "@/lib/import/receipt-ocr";
import { centsToDecimalString } from "@/lib/money";
import { RECEIPT_ACCEPT } from "@/lib/receipts/format";
import { prepareReceiptFile, ReceiptFileError } from "@/lib/receipts/prepare";
import { useSaveOnce } from "@/lib/use-save-once";

export const collectionReceiptUrl = (id: string) => `/api/collection-receipts/${id}`;

const isPdf = (f: { type: string; name: string }) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

/** Upload a prepared receipt onto a cost line; returns an error message or null. */
async function attach(costId: string, file: { blob: Blob; name: string }): Promise<string | null> {
  const body = new FormData();
  body.set("costId", costId);
  body.set("file", file.blob, file.name);
  const res = await fetch("/api/collection-receipts", { method: "POST", body }).catch(() => null);
  if (!res) return "No answer from the app. Add it again when you're back online.";
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return res.ok ? null : (json.error ?? "The receipt couldn't be added.");
}

interface Draft {
  id?: string;
  paidOn: string;
  label: string;
  amount: string;
  file: { blob: Blob; name: string } | null;
}

/**
 * An item's other costs (grading, shipping, sales tax) or selling costs (fees, postage) line by line, each with its
 * receipt. "Read a receipt" reads a photo or PDF on this device and fills the line in for the person to check.
 */
export function CostLines({
  item,
  kind,
  canEdit,
  currency,
  today,
}: {
  item: CollectionItemView;
  kind: CostKind;
  canEdit: boolean;
  currency: string;
  today: string;
}) {
  const router = useRouter();
  const lines = item.costs.filter((c) => c.kind === kind);
  const typed = kind === "other" ? item.otherCostsCents : (item.sellingCostsCents ?? 0);
  const total = lines.length ? lines.reduce((s, l) => s + l.cents, 0) : typed;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [attachingTo, setAttachingTo] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();
  const reader = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const linePicker = useRef<HTMLInputElement>(null);
  const defaultDay = kind === "selling" ? (item.soldOn ?? today) : today;
  const title = kind === "other" ? "Other costs" : "Selling costs";

  let problem: string | null = null;
  if (draft) {
    try {
      checkDay(draft.paidOn, "Paid", today);
      if (!draft.label.trim()) problem = "Say what it was for.";
      if (parseItemMoney(draft.amount, "Amount", null) === null) problem ??= "Enter the amount.";
    } catch (err) {
      problem = err instanceof CollectionInputError ? err.message : "Check the line.";
    }
  }

  async function prepare(file: File) {
    try {
      return await prepareReceiptFile(file);
    } catch (err) {
      toast.error(err instanceof ReceiptFileError ? err.message : `${file.name} couldn't be read.`);
      return null;
    }
  }

  async function readFile(file: File) {
    const prepared = await prepare(file);
    if (!prepared) return;
    setReading(0);
    setNote(null);
    try {
      const r = await readReceipt(prepared.blob, isPdf(file), today, (p) => setReading(p));
      setDraft((d) => ({
        id: d?.id,
        paidOn: r.date ?? d?.paidOn ?? defaultDay,
        label: r.label ?? d?.label ?? r.vendor?.slice(0, COLLECTION_LIMITS.costLabel) ?? "",
        amount: r.totalCents !== null ? centsToDecimalString(r.totalCents) : (d?.amount ?? ""),
        file: prepared,
      }));
      setNote(
        r.totalCents === null
          ? "No amount could be read: type it in. The receipt is attached."
          : r.totalLabeled
            ? "Filled in from the receipt: check it before saving."
            : "No total line was found, so the largest amount is filled in: check it before saving.",
      );
    } catch (err) {
      setDraft((d) => ({ id: d?.id, paidOn: d?.paidOn ?? defaultDay, label: d?.label ?? "", amount: d?.amount ?? "", file: prepared }));
      setNote(err instanceof ReceiptReadError ? err.message : "The receipt couldn't be read: type the figures. It's attached.");
    } finally {
      setReading(null);
    }
  }

  function save() {
    if (!draft || problem) return;
    const d = draft;
    startTransition(async () => {
      const res = await saveOnce((saveId) => saveCollectionCostAction({ itemId: item.id, id: d.id, kind, paidOn: d.paidOn, label: d.label, amount: d.amount }, saveId));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const failed = d.file ? await attach(res.data.id, d.file) : null;
      if (failed) toast.error(`The cost is saved, but its receipt isn't: ${failed}`);
      else toast.success(d.id ? "Cost saved." : "Cost added.");
      setDraft(null);
      setNote(null);
      router.refresh();
    });
  }

  function remove(line: CostLineView) {
    startTransition(async () => {
      const res = await callAction(() => deleteCollectionCostAction({ id: line.id }));
      if (res.ok) router.refresh();
      else toast.error(res.error);
    });
  }

  function detach(line: CostLineView) {
    startTransition(async () => {
      const res = await callAction(() => detachCollectionReceiptAction({ costId: line.id }));
      if (res.ok) router.refresh();
      else toast.error(res.error);
    });
  }

  async function attachTo(costId: string, file: File) {
    const prepared = await prepare(file);
    if (!prepared) return;
    setAttachingTo(costId);
    const failed = await attach(costId, prepared);
    setAttachingTo(null);
    if (failed) toast.error(failed);
    else {
      toast.success("Receipt added.");
      router.refresh();
    }
  }

  if (!canEdit && !lines.length) return null;
  const busy = pending || reading !== null;
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>{title}</Label>
        <Money cents={total} currency={currency} className="text-sm" />
      </div>
      {lines.length > 0 && (
        <ul className="grid gap-1 text-xs">
          {lines.map((l) => (
            <li key={l.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2">
              <span className="num text-muted-foreground">{formatDateShort(l.paidOn)}</span>
              <span className="flex min-w-0 items-center gap-1">
                <span className="truncate">{l.label}</span>
                {l.receipt && (
                  <a href={collectionReceiptUrl(l.receipt.id)} target="_blank" rel="noreferrer" title={l.receipt.fileName} className="shrink-0 text-muted-foreground hover:text-foreground">
                    {l.receipt.contentType === "application/pdf" ? <FileText className="size-3.5" /> : <Paperclip className="size-3.5" />}
                    <span className="sr-only">Receipt: {l.receipt.fileName}</span>
                  </a>
                )}
              </span>
              <Money cents={l.cents} currency={currency} className="text-xs" />
              {canEdit ? (
                <span className="flex items-center">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={l.receipt ? `Remove the receipt from ${l.label}` : `Attach a receipt to ${l.label}`}
                    disabled={busy || attachingTo !== null}
                    onClick={() => {
                      if (l.receipt) detach(l);
                      else {
                        setAttachingTo(null);
                        linePicker.current!.dataset.cost = l.id;
                        linePicker.current!.click();
                      }
                    }}
                  >
                    {attachingTo === l.id ? <Spinner /> : l.receipt ? <X /> : <Paperclip />}
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Change ${l.label}`}
                    disabled={busy}
                    onClick={() => {
                      setNote(null);
                      setDraft({ id: l.id, paidOn: l.paidOn, label: l.label, amount: centsToDecimalString(l.cents), file: null });
                    }}
                  >
                    <Pencil />
                  </Button>
                  <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove ${l.label}`} disabled={busy} onClick={() => remove(l)}>
                    <X />
                  </Button>
                </span>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit && !draft && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="xs" variant="outline" disabled={busy || lines.length >= COLLECTION_LIMITS.costs} onClick={() => setDraft({ paidOn: defaultDay, label: "", amount: "", file: null })}>
            <Plus /> Add a cost
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={busy || lines.length >= COLLECTION_LIMITS.costs} onClick={() => reader.current?.click()}>
            {reading !== null ? <Spinner /> : <ScanText />} {reading !== null ? `Reading… ${Math.round(reading * 100)}%` : "Read a receipt…"}
          </Button>
        </div>
      )}
      {canEdit && !draft && !lines.length && typed > 0 && (
        <p className="text-[11px] text-muted-foreground">
          The <Money cents={typed} currency={currency} className="text-[11px]" /> typed in stays as a line of its own when you add one.
        </p>
      )}

      {draft && (
        <div
          className="grid gap-2 rounded-md border border-hairline p-2"
          onKeyDown={onEnter(() => !busy && save())}
          data-unsaved={draft.label.trim() || draft.amount.trim() ? `Press ${draft.id ? "Save" : "Add"} for the cost you typed, or Cancel it, then save the item.` : undefined}
        >
          <div className="grid grid-cols-[8.5rem_minmax(0,1fr)_6rem] gap-2">
            <Input aria-label="Paid on" type="date" className="num" max={today} value={draft.paidOn} onChange={(e) => setDraft({ ...draft, paidOn: e.target.value })} />
            <Input
              aria-label="What it was for"
              placeholder={kind === "other" ? "Grading (PSA)" : "Fees (eBay)"}
              maxLength={COLLECTION_LIMITS.costLabel}
              value={draft.label}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              autoFocus
            />
            <Input aria-label="Amount" inputMode="decimal" className="num" placeholder="0.00" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            {draft.file ? (
              <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
                <Paperclip className="size-3 shrink-0" />
                <span className="truncate">{draft.file.name}</span>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="Don't attach it" onClick={() => setDraft({ ...draft, file: null })}>
                  <X />
                </Button>
              </span>
            ) : (
              <>
                <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => reader.current?.click()}>
                  {reading !== null ? <Spinner /> : <ScanText />} {reading !== null ? `Reading… ${Math.round(reading * 100)}%` : "Read a receipt…"}
                </Button>
                <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => picker.current?.click()}>
                  <Paperclip /> Attach without reading
                </Button>
              </>
            )}
          </div>
          {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
          {problem && (draft.label.trim() || draft.amount.trim()) && <p className="text-xs text-destructive">{problem}</p>}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setNote(null);
              }}
            >
              Cancel
            </Button>
            <Button type="button" size="xs" disabled={busy || !!problem} onClick={save}>
              {pending && <Spinner />} {draft.id ? "Save" : "Add"}
            </Button>
          </div>
        </div>
      )}
      {canEdit && (
        <p className="text-[11px] text-muted-foreground">
          Receipts are read on this device; only the figures you save and the receipt itself (photos shrunk, location removed) are stored.
        </p>
      )}

      <input
        ref={reader}
        type="file"
        accept={RECEIPT_ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void readFile(f);
        }}
      />
      <input
        ref={picker}
        type="file"
        accept={RECEIPT_ACCEPT}
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f || !draft) return;
          const prepared = await prepare(f);
          if (prepared) setDraft((d) => (d ? { ...d, file: prepared } : d));
        }}
      />
      <input
        ref={linePicker}
        type="file"
        accept={RECEIPT_ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          const costId = e.target.dataset.cost;
          e.target.value = "";
          if (f && costId) void attachTo(costId, f);
        }}
      />
    </div>
  );
}
