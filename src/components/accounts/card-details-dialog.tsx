"use client";

import { Pencil } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { saveCardDetailsAction } from "@/lib/actions/cards";
import { callAction } from "@/lib/call-action";
import { MAX_LIMIT_CENTS } from "@/lib/finance/cards";
import { centsToDecimalString, formatCents, parseMoneyToCents } from "@/lib/money";

/** "Limit and closing day…" for one card: what the bank doesn't send, typed by a person who edits the card. */
export function CardDetailsButton({
  card,
}: {
  card: {
    id: string;
    name: string;
    currency: string;
    limitSource: "bank" | "typed" | null;
    limitCents: number | null;
    closingBasis: "statements" | "typed" | null;
    typed: { limitCents: number | null; closingDay: number | null };
  };
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(card.typed.limitCents ? centsToDecimalString(card.typed.limitCents) : "");
  const [day, setDay] = useState(card.typed.closingDay ? String(card.typed.closingDay) : "");
  const [pending, startTransition] = useTransition();
  const fromBank = card.limitSource === "bank";
  const limitCents = limit.trim() ? parseMoneyToCents(limit) : null;
  const dayNum = day.trim() ? Number(day) : null;
  const problem =
    limit.trim() && (limitCents === null || limitCents <= 0 || limitCents > MAX_LIMIT_CENTS)
      ? "Enter a limit like 5000."
      : dayNum !== null && (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31)
        ? "The closing day is a day of the month, 1 to 31."
        : null;

  function save() {
    if (problem) return;
    startTransition(async () => {
      const res = await callAction(() => saveCardDetailsAction({ accountId: card.id, details: { limitCents, closingDay: dayNum } }));
      if (res.ok) {
        toast.success("Saved.");
        setOpen(false);
      } else toast.error(res.error);
    });
  }

  return (
    <>
      <Button variant="ghost" size="icon-sm" aria-label={`Limit and closing day of ${card.name}`} onClick={() => setOpen(true)}>
        <Pencil />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Limit and closing day</DialogTitle>
            <DialogDescription className="truncate">{card.name}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="card-limit">Credit limit</Label>
              <Input
                id="card-limit"
                inputMode="decimal"
                className="num"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                placeholder={fromBank && card.limitCents ? centsToDecimalString(card.limitCents) : "5000"}
              />
              <p className="text-[11px] text-muted-foreground">
                {fromBank && card.limitCents
                  ? `The bank sends ${formatCents(card.limitCents, { currency: card.currency, hideCents: true })}, which is used; this is kept for when it stops.`
                  : "Your bank's feed doesn't send one: it's on your statement or in the card's app."}
              </p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="card-day">Statement closing day</Label>
              <Input id="card-day" inputMode="numeric" className="num w-24" value={day} onChange={(e) => setDay(e.target.value)} placeholder="21" />
              <p className="text-[11px] text-muted-foreground">
                {card.closingBasis === "statements"
                  ? "PDF statements imported here already show it, and they win; this is only used without them."
                  : "The day of the month the statement closes. Importing a PDF statement shows it too, and it wins."}
              </p>
            </div>
            {problem && <p className="text-xs text-destructive">{problem}</p>}
          </div>
          <DialogFooter>
            <Button onClick={save} disabled={pending || !!problem}>
              {pending && <Spinner />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
