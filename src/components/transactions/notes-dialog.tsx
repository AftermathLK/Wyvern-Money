"use client";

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
import { Textarea } from "@/components/ui/textarea";
import { updateTransactionAction } from "@/lib/actions/transactions";
import { callAction } from "@/lib/call-action";
import type { TxView } from "@/lib/data/transactions";

const tagsIn = (s: string) =>
  s
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

export function NotesDialog({ tx, open, onOpenChange }: { tx: TxView; open: boolean; onOpenChange: (o: boolean) => void }) {
  // As they were when this opened, whatever the page behind it learns meanwhile.
  const [shown] = useState({ notes: tx.notes, tags: tx.tags });
  const [notes, setNotes] = useState(shown.notes ?? "");
  const [tags, setTags] = useState(shown.tags.join(", "));
  const [pending, startTransition] = useTransition();

  function save() {
    // Only what was changed here, so the other one can't undo somebody else's change.
    const changed = {
      ...(notes.trim() !== (shown.notes ?? "").trim() ? { notes: notes.trim() || null } : {}),
      ...(tagsIn(tags).join() !== shown.tags.join() ? { tags: tagsIn(tags) } : {}),
    };
    if (!Object.keys(changed).length) return onOpenChange(false);
    startTransition(async () => {
      const res = await callAction(() => updateTransactionAction({ id: tx.id, ...changed, shown }));
      if (res.ok) {
        toast.success("Saved.");
        onOpenChange(false);
      } else toast.error(res.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Notes &amp; tags</DialogTitle>
          <DialogDescription className="truncate">
            {tx.payee} · <span className="font-mono text-xs">{tx.rawDescription}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="tx-notes">Notes</Label>
            <Textarea id="tx-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} className="min-h-24" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="tx-tags">Tags</Label>
            <Input id="tx-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="vacation, reimbursable" />
            <p className="text-[11px] text-muted-foreground">Comma separated, up to 20.</p>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={save} disabled={pending}>
            {pending && <Spinner />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
