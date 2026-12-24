"use client";

import { ExternalLink } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { connectSnaptradeAction } from "@/lib/actions/connections";
import { callAction } from "@/lib/call-action";
import { toastSyncSummary } from "./sync-toast";

export function SnaptradeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [userId, setUserId] = useState("");
  const [userSecret, setUserSecret] = useState("");
  const [commercial, setCommercial] = useState(false);
  const [portalUrl, setPortalUrl] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit() {
    startTransition(async () => {
      const res = await callAction(() => connectSnaptradeAction(commercial ? { userId, userSecret } : {}));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setUserSecret("");
      if (res.data.summary) toastSyncSummary("SnapTrade", res.data.summary);
      if (res.data.portalUrl) {
        // Nothing linked at SnapTrade yet: link a brokerage in the portal, then Sync now.
        setPortalUrl(res.data.portalUrl);
        window.open(res.data.portalUrl, "_blank", "noopener,noreferrer");
      } else if (res.data.summary?.status !== "error") {
        onOpenChange(false);
      }
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) {
          setPortalUrl(null);
          setCommercial(false);
          setUserId("");
          setUserSecret("");
        }
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Connect brokerages via SnapTrade</DialogTitle>
          <DialogDescription>
            Imports every brokerage already linked to your SnapTrade account. If none is linked yet, the SnapTrade
            Connection Portal opens so you can link one; then press <strong>Sync now</strong> on the SnapTrade
            connection.
          </DialogDescription>
        </DialogHeader>
        {portalUrl ? (
          <div className="grid gap-3 text-sm">
            <p>
              No brokerage is linked at SnapTrade yet, so the Connection Portal opened in a new tab. If it was blocked,
              use the link below. After linking, press <strong>Sync now</strong> on the SnapTrade connection.
            </p>
            <Button asChild variant="outline">
              <a href={portalUrl} target="_blank" rel="noreferrer">
                Open Connection Portal <ExternalLink />
              </a>
            </Button>
          </div>
        ) : commercial ? (
          // Only commercial keys need these. Kept out of the default view and marked so browsers and
          // password managers don't fill the household login into them (it would be stored as the
          // SnapTrade user and break every sync).
          <div className="grid gap-4">
            <p className="text-xs text-muted-foreground">
              Enter the SnapTrade user ID and user secret that were registered for you (stored encrypted, never shown
              again).
            </p>
            <div className="grid gap-2">
              <Label htmlFor="st-user">SnapTrade user ID</Label>
              <Input
                id="st-user"
                name="snaptrade-user-id"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="st-secret">User secret</Label>
              <Input
                id="st-secret"
                name="snaptrade-user-secret"
                type="password"
                value={userSecret}
                onChange={(e) => setUserSecret(e.target.value)}
                autoComplete="new-password"
                data-1p-ignore
                data-lpignore="true"
              />
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Personal API keys need nothing else.{" "}
            <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setCommercial(true)}>
              Using commercial keys?
            </button>
          </p>
        )}
        <DialogFooter>
          {portalUrl ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <Button onClick={submit} disabled={pending}>
              {pending && <Spinner />} {pending ? "Importing…" : "Connect and import"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
