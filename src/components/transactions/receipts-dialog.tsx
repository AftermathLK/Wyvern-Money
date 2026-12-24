"use client";

import { Camera, Download, ExternalLink, FileText, ImageOff, Paperclip, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { deleteReceiptAction } from "@/lib/actions/receipts";
import { callAction } from "@/lib/call-action";
import type { TxReceiptView, TxView } from "@/lib/data/transactions";
import { formatDateShort, formatDateTime } from "@/lib/dates";
import { formatBytes, MAX_RECEIPTS_PER_TRANSACTION, RECEIPT_ACCEPT } from "@/lib/receipts/format";
import { prepareReceiptFile, ReceiptFileError } from "@/lib/receipts/prepare";
import { cn } from "@/lib/utils";

/** When it was added, in the viewer's own time zone (the dialog only renders in the browser). */
const ADDED = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const fileUrl = (id: string, download = false) => `/api/receipts/${id}${download ? "?download=1" : ""}`;

function ReceiptTile({ receipt, editable }: { receipt: TxReceiptView; editable: boolean }) {
  const router = useRouter();
  const [missing, setMissing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const isImage = receipt.contentType.startsWith("image/");

  function remove() {
    startTransition(async () => {
      const res = await callAction(() => deleteReceiptAction({ id: receipt.id }));
      if (!res.ok) toast.error(res.error);
      else {
        toast.success(`Deleted ${res.data.fileName}.`);
        router.refresh();
      }
      setConfirming(false);
    });
  }

  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-hairline bg-card">
      <a
        href={fileUrl(receipt.id)}
        target="_blank"
        rel="noopener"
        className="relative grid h-28 place-items-center overflow-hidden rounded-t-lg sm:h-36 bg-muted/40 text-muted-foreground"
        aria-label={`Open ${receipt.fileName}`}
      >
        {missing ? (
          <span className="flex flex-col items-center gap-1 text-xs">
            <ImageOff className="size-5" /> File missing
          </span>
        ) : isImage ? (
          // eslint-disable-next-line @next/next/no-img-element -- a private file behind the session, not an optimizable asset
          <img src={fileUrl(receipt.id)} alt="" loading="lazy" className="absolute inset-0 size-full object-cover object-top" onError={() => setMissing(true)} />
        ) : (
          <span className="flex flex-col items-center gap-1 text-xs">
            <FileText className="size-7" /> PDF
          </span>
        )}
      </a>
      <div className="grid gap-1.5 p-2">
        <div className="min-w-0">
          <div className="truncate text-sm" title={receipt.fileName}>
            {receipt.fileName}
          </div>
          <div className="num text-[11px] text-muted-foreground">
            {formatBytes(receipt.sizeBytes)} · <span title={formatDateTime(receipt.createdAt)}>added {ADDED.format(new Date(receipt.createdAt))}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {confirming ? (
            <>
              <Button size="xs" variant="destructive" onClick={remove} disabled={pending}>
                {pending && <Spinner />} Delete it
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
                Keep
              </Button>
            </>
          ) : (
            <>
              <Button size="xs" variant="ghost" asChild>
                <a href={fileUrl(receipt.id)} target="_blank" rel="noopener">
                  <ExternalLink /> Open
                </a>
              </Button>
              <Button size="xs" variant="ghost" asChild>
                <a href={fileUrl(receipt.id, true)} download>
                  <Download /> Save
                </a>
              </Button>
              {editable && (
                <Button size="xs" variant="ghost" className="ml-auto text-muted-foreground hover:text-destructive" onClick={() => setConfirming(true)} aria-label={`Delete ${receipt.fileName}`}>
                  <Trash2 />
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </li>
  );
}

export function ReceiptsDialog({
  tx,
  editable,
  open,
  onOpenChange,
}: {
  tx: TxView;
  editable: boolean;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const router = useRouter();
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const room = MAX_RECEIPTS_PER_TRANSACTION - tx.receipts.length;

  async function upload(files: File[]) {
    if (!files.length || progress) return;
    if (files.length > room) {
      toast.error(room ? `Only ${room} more can be attached here (${MAX_RECEIPTS_PER_TRANSACTION} at most).` : `This transaction already has ${MAX_RECEIPTS_PER_TRANSACTION} receipts.`);
      return;
    }
    let added = 0;
    setProgress({ done: 0, total: files.length });
    for (const [i, file] of files.entries()) {
      try {
        const { blob, name } = await prepareReceiptFile(file);
        const body = new FormData();
        body.set("transactionId", tx.id);
        body.set("file", blob, name);
        const res = await fetch("/api/receipts", { method: "POST", body });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) toast.error(json.error ?? `${file.name} couldn't be attached.`);
        else added++;
      } catch (err) {
        toast.error(err instanceof ReceiptFileError ? err.message : `${file.name} couldn't be attached.`);
      }
      setProgress({ done: i + 1, total: files.length });
    }
    setProgress(null);
    if (added) {
      toast.success(added === 1 ? "Receipt attached." : `${added} receipts attached.`);
      router.refresh();
    }
  }

  function picked(e: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    void upload(files);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Receipts</DialogTitle>
          <DialogDescription className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            <span className="truncate">{tx.payee}</span>
            <span>·</span>
            <span className="num">{formatDateShort(tx.date)}</span>
            <span>·</span>
            <Money cents={tx.amountCents} currency={tx.currency} className="text-sm" />
          </DialogDescription>
        </DialogHeader>

        {tx.receipts.length ? (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {tx.receipts.map((r) => (
              <ReceiptTile key={r.id} receipt={r} editable={editable} />
            ))}
          </ul>
        ) : (
          !editable && <p className="text-sm text-muted-foreground">No receipts on this transaction.</p>
        )}

        {editable && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void upload([...e.dataTransfer.files]);
            }}
            className={cn(
              "grid gap-3 rounded-lg border border-dashed border-hairline p-4 text-center transition-colors",
              dragging && "border-networth bg-networth/5",
            )}
          >
            {progress ? (
              <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Spinner /> Attaching {progress.total > 1 ? `${Math.min(progress.done + 1, progress.total)} of ${progress.total}` : "the receipt"}…
              </div>
            ) : (
              <>
                <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Paperclip className="size-4" />
                  {room > 0 ? "Drop photos or PDFs here, or" : `This transaction has ${MAX_RECEIPTS_PER_TRANSACTION} receipts, the most it can hold.`}
                </div>
                {room > 0 && (
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => camera.current?.click()}>
                      <Camera /> Take a photo
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => picker.current?.click()}>
                      <Upload /> Choose files
                    </Button>
                  </div>
                )}
              </>
            )}
            <p className="text-[11px] text-muted-foreground">
              Up to {MAX_RECEIPTS_PER_TRANSACTION} per transaction, 10 MB each. Photos are shrunk and lose their location data before they leave this device.
            </p>
            <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={picked} />
            <input ref={picker} type="file" accept={RECEIPT_ACCEPT} multiple className="hidden" onChange={picked} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
