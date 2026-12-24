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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { createManualAccountAction } from "@/lib/actions/accounts";
import { parseMoneyToCents } from "@/lib/money";
import { MANUAL_ACCOUNT_CLASSES } from "@/lib/providers/manual/classes";
import { useSaveOnce } from "@/lib/use-save-once";
import { BalanceInput } from "./balance-input";
import { ACCOUNT_CLASS_LABELS, LIABILITY_CLASSES } from "./labels";

type ManualClass = (typeof MANUAL_ACCOUNT_CLASSES)[number];

export function ManualAccountDialog({ open, onOpenChange, currency }: { open: boolean; onOpenChange: (o: boolean) => void; currency: string }) {
  const [name, setName] = useState("");
  const [accountClass, setAccountClass] = useState<ManualClass>("real_estate");
  const [balance, setBalance] = useState("");
  const [institution, setInstitution] = useState("");
  const [visibility, setVisibility] = useState<"personal" | "shared">("personal");
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();
  const valid = name.trim().length > 0 && parseMoneyToCents(balance || "0") !== null;

  function submit() {
    startTransition(async () => {
      const res = await saveOnce((saveId) => createManualAccountAction({
        name,
        accountClass,
        balance: balance || "0",
        visibility,
        institutionName: institution || undefined,
      }, saveId));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`${name} added.`);
      setName("");
      setBalance("");
      setInstitution("");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a manual account</DialogTitle>
          <DialogDescription>Track a home, vehicle, cash or anything without a bank feed. Update its value any time.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="ma-name">Name</Label>
            <Input id="ma-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Family home" />
          </div>
          <div className="grid grid-cols-2 items-start gap-3">
            <div className="grid gap-2">
              <Label htmlFor="ma-type">Type</Label>
              <Select value={accountClass} onValueChange={(v) => setAccountClass(v as ManualClass)}>
                <SelectTrigger id="ma-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MANUAL_ACCOUNT_CLASSES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {ACCOUNT_CLASS_LABELS[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ma-balance">{LIABILITY_CLASSES.has(accountClass) ? "Amount owed" : "Current value"}</Label>
              <BalanceInput id="ma-balance" value={balance} onChange={setBalance} accountClass={accountClass} currency={currency} placeholder="0.00" />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="ma-inst">Institution / note (optional)</Label>
            <Input id="ma-inst" value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="Zillow estimate" />
          </div>
          <div className="grid gap-2">
            <Label id="ma-visibility">Visibility</Label>
            <RadioGroup value={visibility} onValueChange={(v) => setVisibility(v as "personal" | "shared")} aria-labelledby="ma-visibility" className="grid-cols-2">
              <label className="flex items-center gap-2 rounded-lg border border-hairline p-2.5 text-sm">
                <RadioGroupItem value="personal" aria-label="Personal" /> Personal
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-hairline p-2.5 text-sm">
                <RadioGroupItem value="shared" aria-label="Shared" /> Shared
              </label>
            </RadioGroup>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={!valid || pending}>
            {pending && <Spinner />} Add account
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
