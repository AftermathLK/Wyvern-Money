"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { removePaperlessLinkAction, savePaperlessLinkAction } from "@/lib/actions/paystubs";
import { callAction } from "@/lib/call-action";
import type { PaperlessLinkView } from "@/lib/data/paystubs";

/**
 * Link the person's own Paperless-ngx. The token is checked against Paperless, stored encrypted and
 * never shown again; only documents with the tag are read, as text.
 */
export function PaperlessDialog({ link, onClose }: { link: PaperlessLinkView | null; onClose: () => void }) {
  const router = useRouter();
  const [baseUrl, setBaseUrl] = useState(link?.baseUrl ?? "");
  const [tagName, setTagName] = useState(link?.tagName ?? "paystub");
  const [token, setToken] = useState("");
  const [pending, startTransition] = useTransition();

  function save() {
    startTransition(async () => {
      const res = await callAction(() => savePaperlessLinkAction({ baseUrl, tagName, token: token || undefined }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(link ? "Paperless settings saved." : `Linked: documents tagged "${res.data.tagName}" can be checked.`);
      router.refresh();
      onClose();
    });
  }

  function unlink() {
    startTransition(async () => {
      const res = await callAction(() => removePaperlessLinkAction());
      if (!res.ok) return void toast.error(res.error);
      toast.success("Paperless unlinked. Paystubs already added stay.");
      router.refresh();
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Paperless</DialogTitle>
          <DialogDescription>
            Bring in paystubs you keep in Paperless-ngx. Only documents with your tag are read, as their text; files never leave
            Paperless and nothing is saved until you check each one.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="pl-url">Address</Label>
            <Input id="pl-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://192.168.1.10:8000" autoComplete="off" />
            <p className="text-[11px] text-muted-foreground">As this server reaches it (on your network), not necessarily as your browser does.</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pl-tag">Tag</Label>
            <Input id="pl-tag" value={tagName} onChange={(e) => setTagName(e.target.value)} maxLength={100} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pl-token">API token</Label>
            <Input
              id="pl-token"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={link ? "Saved: leave empty to keep it" : "From Paperless: My Profile → API Auth Token"}
              autoComplete="off"
            />
          </div>
          <div className="rounded-lg border border-hairline bg-muted/30 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">Safest setup</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4">
              <li>In Paperless, make a user just for this, with only the “View” permission on documents (no admin).</li>
              <li>Tag your paystubs (e.g. “paystub”) and give that user view access to them, and to nothing else.</li>
              <li>Sign in as that user, create its API token, and paste it here.</li>
            </ol>
          </div>
        </div>
        <DialogFooter className="gap-2">
          {link && (
            <Button variant="ghost" onClick={unlink} disabled={pending} className="sm:mr-auto">
              Unlink
            </Button>
          )}
          <Button onClick={save} disabled={pending || !baseUrl.trim() || !tagName.trim() || (!link && !token.trim())}>
            {pending && <Spinner />} {link ? "Save" : "Link"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
