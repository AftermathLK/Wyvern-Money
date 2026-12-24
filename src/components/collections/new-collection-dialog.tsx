"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { createCollectionAction } from "@/lib/actions/collections";
import { useSaveOnce } from "@/lib/use-save-once";

/** A new collection: its name and whether the household shares it. */
export function NewCollectionDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<"personal" | "shared">("personal");
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  function create() {
    if (!name.trim()) return;
    startTransition(async () => {
      const res = await saveOnce((saveId) => createCollectionAction({ name, visibility }, saveId));
      if (res.ok) {
        toast.success(`${name.trim()} created.`);
        setName("");
        onCreated(res.data.id);
      } else toast.error(res.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New collection</DialogTitle>
          <DialogDescription>An account worth what its items are. It counts in net worth and shows on Accounts.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="collection-name">Name</Label>
            <Input id="collection-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Pokémon cards" autoFocus />
          </div>
          <div className="grid gap-2">
            <Label>Who sees it</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={visibility}
              onValueChange={(v) => v && setVisibility(v as "personal" | "shared")}
              className="justify-start"
            >
              <ToggleGroupItem value="personal">Only me</ToggleGroupItem>
              <ToggleGroupItem value="shared">The household</ToggleGroupItem>
            </ToggleGroup>
            <p className="text-[11px] text-muted-foreground">
              {visibility === "personal"
                ? "Nobody else sees it or its items, whatever their role."
                : "Every member sees it; editors add and change items, as on any shared account."}
            </p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={pending || !name.trim()}>
              {pending && <Spinner />} Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
