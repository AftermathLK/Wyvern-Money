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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { connectSimplefinAction } from "@/lib/actions/connections";
import { useSaveOnce } from "@/lib/use-save-once";
import { toastSyncSummary } from "./sync-toast";

export function SimplefinDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [includePending, setIncludePending] = useState(false);
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  function submit() {
    startTransition(async () => {
      const res = await saveOnce((saveId) => connectSimplefinAction({ setupToken: token, displayName: name || undefined, includePending }, saveId));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toastSyncSummary(name || "SimpleFIN", res.data.summary);
      setToken("");
      setName("");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Connect SimpleFIN Bridge</DialogTitle>
          <DialogDescription>
            Paste a one-time <strong>Setup Token</strong> from SimpleFIN Bridge. It’s exchanged for an access URL that is
            stored encrypted and never shown again.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="sf-token">Setup token</Label>
            <Textarea
              id="sf-token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="aHR0cHM6Ly9icmlkZ2Uuc2ltcGxlZmluLm9yZy9zaW1wbGVmaW4vY2xhaW0v…"
              className="num min-h-20 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="sf-name">Display name (optional)</Label>
            <Input id="sf-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="SimpleFIN Bridge" />
          </div>
          <label className="flex items-start gap-3 rounded-lg border border-hairline p-3">
            <Switch checked={includePending} onCheckedChange={setIncludePending} className="mt-0.5" />
            <span className="grid gap-0.5 text-sm">
              <span className="font-medium">Include pending transactions</span>
              <span className="text-xs text-muted-foreground">Requests pending=1. Pending rows are replaced when they post.</span>
            </span>
          </label>
          <p className="text-xs text-muted-foreground">
            Guardrails: at most 24 requests/day, 90-day windows with a 7-day overlap. Institution errors are shown as warnings
            and never delete your data.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" asChild>
            <a href="https://beta-bridge.simplefin.org/" target="_blank" rel="noreferrer">
              Get a token <ExternalLink />
            </a>
          </Button>
          <Button onClick={submit} disabled={pending || token.trim().length < 10}>
            {pending && <Spinner />} Connect
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
