"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { BalanceInput } from "@/components/accounts/balance-input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { createEmailCardAccountAction } from "@/lib/actions/email";
import type { EmailCardView } from "@/lib/data/email";
import { useSaveOnce } from "@/lib/use-save-once";

/** A new manual card account for a card that showed up in the alerts. */
export function EmailCardAccountDialog({ card, currency, onClose }: { card: EmailCardView; currency: string; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(card.cardName ?? `${card.bankLabel} card ${card.last4}`);
  const [visibility, setVisibility] = useState<"personal" | "shared">("personal");
  const [owed, setOwed] = useState("");
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  function create() {
    startTransition(async () => {
      const res = await saveOnce((saveId) => createEmailCardAccountAction({ cardId: card.id, name, visibility, owed: owed || undefined }, saveId));
      if (!res.ok) return void toast.error(res.error);
      const { imported, duplicates } = res.data;
      toast.success(
        imported + duplicates
          ? `Account added: ${imported} ${imported === 1 ? "alert" : "alerts"} recorded${duplicates ? `, ${duplicates} already there` : ""}.`
          : "Account added. The card's next alerts go there.",
      );
      router.refresh();
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New card account</DialogTitle>
          <DialogDescription>
            A manual credit card account for {card.bankLabel} ····{card.last4}. Its payments come from the alerts, and each statement
            notice sets what it owes.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="ec-name">Name</Label>
            <Input id="ec-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ec-vis">Who sees it</Label>
            <Select value={visibility} onValueChange={(v) => setVisibility(v as "personal" | "shared")}>
              <SelectTrigger id="ec-vis" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="personal">Just me</SelectItem>
                <SelectItem value="shared">The household</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ec-owed">Owed today (optional)</Label>
            <BalanceInput id="ec-owed" value={owed} onChange={setOwed} accountClass="credit_card" currency={currency} placeholder="1,250.00" />
            <p className="text-xs text-muted-foreground">Leave it empty and the next statement notice sets it.</p>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={create} disabled={pending || !name.trim()}>
            {pending && <Spinner />} Add account
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
