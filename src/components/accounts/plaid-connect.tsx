"use client";

import { useState } from "react";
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
import { completePlaidLinkAction, discardPlaidLinkAction, preparePlaidLinkAction, syncConnectionAction } from "@/lib/actions/connections";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { PLAID_SCRIPT } from "@/lib/http/csp";
import { loadScript } from "./labels";
import { toastSyncSummary } from "./sync-toast";

const TRIAL_ITEM_CAP = 10;

interface PlaidMetadata {
  institution?: { name?: string; institution_id?: string } | null;
}
interface PlaidHandler {
  open(): void;
  destroy(): void;
}
declare global {
  interface Window {
    Plaid?: {
      create(opts: {
        token: string;
        onSuccess: (publicToken: string, metadata: PlaidMetadata) => void;
        onExit?: (err: { display_message?: string; error_message?: string } | null) => void;
      }): PlaidHandler;
    };
  }
}

type Pending =
  | { kind: "production"; linkToken: string; productionItems: number }
  | { kind: "duplicate"; publicToken: string; institution: PlaidMetadata["institution"]; message: string };

/**
 * Plaid Link flow with guardrails:
 *  - Production: confirm before opening Link (Trial plans cap live Items at 10).
 *  - Duplicate institution: ask before keeping a second Item for the same bank (declined Items are removed).
 * `connectionId` switches to update mode (re-authenticate an existing Item).
 */
export function usePlaidConnect(opts: { connectionId?: string; onDone?: () => void } = {}) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  async function openLink(linkToken: string) {
    await loadScript(PLAID_SCRIPT);
    if (!window.Plaid) throw new Error("Plaid Link failed to initialize.");
    const handler = window.Plaid.create({
      token: linkToken,
      onSuccess: (publicToken, metadata) => {
        handler.destroy();
        if (opts.connectionId) {
          void finishUpdateMode(opts.connectionId);
        } else {
          void finish(publicToken, metadata.institution ?? null, false);
        }
      },
      onExit: (err) => {
        handler.destroy();
        setBusy(false);
        if (err) toast.error(err.display_message || err.error_message || "Plaid Link closed with an error.");
      },
    });
    handler.open();
  }

  async function start() {
    setBusy(true);
    try {
      const res = await callAction(() => preparePlaidLinkAction({ connectionId: opts.connectionId ?? null }), NO_ANSWER_READ);
      if (!res.ok) {
        toast.error(res.error);
        setBusy(false);
        return;
      }
      if (res.data.environment === "production" && !opts.connectionId) {
        setPending({ kind: "production", linkToken: res.data.linkToken, productionItems: res.data.productionItems });
        return;
      }
      await openLink(res.data.linkToken);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start Plaid Link.");
      setBusy(false);
    }
  }

  async function finish(publicToken: string, institution: PlaidMetadata["institution"], confirmDuplicate: boolean) {
    const toastId = toast.loading(`Linking ${institution?.name ?? "institution"}…`);
    const res = await callAction(() => completePlaidLinkAction({
      publicToken,
      institutionId: institution?.institution_id ?? null,
      institutionName: institution?.name ?? null,
      confirmDuplicate,
    }));
    toast.dismiss(toastId);
    if (!res.ok) {
      toast.error(res.error);
      setBusy(false);
      return;
    }
    if (res.data.status === "duplicate") {
      setPending({ kind: "duplicate", publicToken, institution, message: res.data.message });
      return;
    }
    toastSyncSummary(institution?.name ?? "Plaid", res.data.summary);
    setBusy(false);
    opts.onDone?.();
  }

  async function finishUpdateMode(connectionId: string) {
    const res = await callAction(() => syncConnectionAction({ connectionId }), NO_ANSWER_READ);
    if (res.ok) toastSyncSummary("Connection", res.data);
    else toast.error(res.error);
    setBusy(false);
    opts.onDone?.();
  }

  const dialog = (
    <AlertDialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
      <AlertDialogContent>
        {pending?.kind === "production" && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Connect a live bank via Plaid Production?</AlertDialogTitle>
              <AlertDialogDescription>
                Plaid Trial plans allow up to {TRIAL_ITEM_CAP} live Items for the whole household. You can see{" "}
                <span className="num font-medium text-foreground">{pending.productionItems}</span> of them. Each successful
                connection — even a duplicate — uses one, and removing an Item does not always free the slot. If someone else here
                may have linked this bank already, ask them first: a link you can&apos;t see isn&apos;t mentioned.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => setBusy(false)}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const token = pending.linkToken;
                  setPending(null);
                  openLink(token).catch((err) => {
                    toast.error(err instanceof Error ? err.message : "Could not open Plaid Link.");
                    setBusy(false);
                  });
                }}
              >
                Continue to Plaid
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
        {pending?.kind === "duplicate" && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Institution already connected</AlertDialogTitle>
              <AlertDialogDescription>
                {pending.message} A second connection is billed separately and can double-count balances. Keep it anyway?
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                onClick={() => {
                  const token = pending.publicToken;
                  setPending(null);
                  setBusy(false);
                  void callAction(() => discardPlaidLinkAction({ publicToken: token })).then((r) =>
                    r.ok ? toast.info("Duplicate connection discarded.") : toast.error(r.error),
                  );
                }}
              >
                Discard duplicate
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const p = pending;
                  setPending(null);
                  void finish(p.publicToken, p.institution, true);
                }}
              >
                Keep both
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );

  return { start, busy, dialog };
}
