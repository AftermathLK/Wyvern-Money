"use client";

import { FileSpreadsheet, FileUp, History, Trash2, Undo2 } from "lucide-react";
import Link from "next/link";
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
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { deleteImportProfileAction, undoImportAction } from "@/lib/actions/imports";
import { callAction } from "@/lib/call-action";
import type { ImportBatchView, ImportProfileView } from "@/lib/data/imports";
import { formatRelativeTime } from "@/lib/dates";

export function ImportHistoryCard({ batches }: { batches: ImportBatchView[] }) {
  // The batch stays set while the dialog animates closed, so its text never flashes "undefined".
  const [undoing, setUndoing] = useState<ImportBatchView | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function undo(b: ImportBatchView) {
    startTransition(async () => {
      const res = await callAction(() => undoImportAction({ id: b.id }));
      if (!res.ok) return void toast.error(res.error);
      const { removed, restored } = res.data;
      toast.success(
        b.kind === "balances"
          ? "Balance import undone."
          : `Removed ${removed} imported transaction${removed === 1 ? "" : "s"}${restored ? `; ${restored} from alert emails ${restored === 1 ? "is" : "are"} unconfirmed again` : ""}.`,
      );
      setOpen(false);
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <History className="size-4" /> CSV imports
        </CardTitle>
        <CardDescription>Your imports, plus others’ imports into shared accounts. Undo removes exactly what an import added.</CardDescription>
        <CardAction>
          <Button size="sm" asChild>
            <Link href="/import">
              <FileUp /> Import CSV
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {batches.length === 0 ? (
          <p className="text-sm text-muted-foreground">No imports yet.</p>
        ) : (
          <ul className="-mx-2 grid grid-cols-1 divide-y divide-hairline">
            {batches.map((b) => (
              <li key={b.id} className="flex items-center gap-3 px-2 py-2.5">
                <FileSpreadsheet className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm">
                    <span className="truncate font-medium">{b.fileName ?? "Import"}</span>
                    <Badge variant="outline" className="h-5 text-[11px] font-normal">
                      {b.kind === "balances" ? "Balances" : b.kind === "plan" ? "Plan history" : "Transactions"}
                    </Badge>
                    {b.undoneAt && (
                      <Badge variant="secondary" className="h-5 text-[11px] font-normal">
                        Undone
                      </Badge>
                    )}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {b.accountName} · <span className="num">{b.importedRows.toLocaleString("en-US")}</span> added
                    {b.confirmedRows > 0 && (
                      <>
                        , <span className="num">{b.confirmedRows.toLocaleString("en-US")}</span> confirmed
                      </>
                    )}
                    {b.skippedRows > 0 && (
                      <>
                        , <span className="num">{b.skippedRows.toLocaleString("en-US")}</span> skipped
                      </>
                    )}{" "}
                    · {b.mine ? "you" : b.byName}, {formatRelativeTime(b.createdAt)}
                  </p>
                </div>
                {b.mine && !b.undoneAt && (
                  <Button size="sm" variant="ghost" onClick={() => (setUndoing(b), setOpen(true))} disabled={pending}>
                    <Undo2 /> Undo
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <AlertDialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo “{undoing?.fileName ?? "this import"}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {undoing?.kind === "balances"
                ? "The daily balances it added are removed and any it replaced are put back."
                : undoing?.kind === "plan"
                  ? `The daily balances and holdings it added are removed, and the ${undoing.importedRows.toLocaleString("en-US")} transactions it added are deleted, including any edits made to them since. This can’t be undone.`
                  : `The ${undoing?.importedRows.toLocaleString("en-US")} transactions it added are deleted, including any edits made to them since.${
                    undoing?.confirmedRows ? ` The ${undoing.confirmedRows.toLocaleString("en-US")} from bank alert emails it confirmed stay, unconfirmed again.` : ""
                  } This can’t be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={(e) => {
                e.preventDefault(); // stay open with a spinner until the undo finishes
                if (undoing) undo(undoing);
              }}
            >
              {pending && <Spinner />} Undo import
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export function ImportProfilesCard({ profiles }: { profiles: ImportProfileView[] }) {
  const [pending, startTransition] = useTransition();
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle>Saved CSV mappings</CardTitle>
        <CardDescription>Column layouts you saved while importing. Only you see yours.</CardDescription>
      </CardHeader>
      <CardContent>
        {profiles.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet — tick “Remember this mapping” during an import.</p>
        ) : (
          <ul className="-mx-2 grid grid-cols-1 divide-y divide-hairline">
            {profiles.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{p.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {p.kind === "balances" ? "Balance history" : "Transactions"} · {p.dateFormat} · {p.amountMode === "debit_credit" ? "debit & credit" : "one amount column"}
                  </div>
                </div>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Delete ${p.name}`}
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const res = await callAction(() => deleteImportProfileAction({ id: p.id }));
                      if (!res.ok) toast.error(res.error);
                    })
                  }
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
