"use client";

import { Lock, LockOpen } from "lucide-react";
import { useRouter } from "next/navigation";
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
import { Spinner } from "@/components/ui/spinner";
import { lockPdfStatementAction, unlockStatementAction } from "@/lib/actions/statements";
import { callAction } from "@/lib/call-action";
import { formatCents } from "@/lib/money";

const rowsText = (n: number) => `${n} transaction${n === 1 ? "" : "s"}`;

/** Lock a PDF statement in one click; when its rows don't add up, the reconcile view opens to tick the rest. */
export function LockPdfButton({ batchId, reconcileHref, currency }: { batchId: string; reconcileHref: string; currency: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const res = await callAction(() => lockPdfStatementAction({ batchId }));
          if (!res.ok) {
            toast.error(res.error);
            return;
          }
          if (res.data.locked) {
            toast.success(`Locked: ${rowsText(res.data.rows)}.`);
            return;
          }
          toast.info(
            res.data.offCents === null
              ? "Its balances weren't recorded: reconcile it by hand."
              : `Its rows here are ${formatCents(res.data.offCents, { currency })} off: tick the rest by hand.`,
          );
          router.push(reconcileHref);
        })
      }
    >
      {pending ? <Spinner /> : <Lock />} Lock
    </Button>
  );
}

/** Unlock the newest statement of an account, after a confirmation. */
export function UnlockStatementButton({ id, closing, rows }: { id: string; closing: string; rows: number }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <LockOpen /> Unlock
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unlock the statement closing {closing}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its {rowsText(rows)} can change again: a bank feed may adjust them, and ones entered by hand can be edited or deleted. Lock it again by
              reconciling it once more.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep it locked</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                startTransition(async () => {
                  const res = await callAction(() => unlockStatementAction({ id }));
                  if (res.ok) {
                    toast.success(`Unlocked: ${rowsText(res.data.rows)} can change again.`);
                    setOpen(false);
                  } else toast.error(res.error);
                });
              }}
            >
              {pending && <Spinner />} Unlock
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
