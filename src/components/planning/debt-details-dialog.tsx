"use client";

import { TriangleAlert } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { clearDebtDetailsAction, saveDebtDetailsAction } from "@/lib/actions/debt";
import { callAction } from "@/lib/call-action";
import type { DebtAccount } from "@/lib/data/debt";
import { addMonths, currentMonth, isISOMonth } from "@/lib/dates";
import { aprInputText, DEBT_KIND_LABELS, DEBT_KINDS, monthlyInterest, parseApr, simulatePlan, type DebtKind } from "@/lib/finance/debt";
import { centsToDecimalString, formatCents, parseMoneyToCents } from "@/lib/money";

export type DebtDialogAccount = Pick<DebtAccount, "id" | "name" | "institution" | "mask" | "currency" | "owedCents" | "kind" | "details" | "hint">;

const paymentLabel = (kind: DebtKind) =>
  kind === "card" || kind === "heloc" ? "Minimum payment" : kind === "mortgage" ? "Principal & interest" : "Monthly payment";

function MoneyField({ id, label, value, onChange, currency, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; currency: string; hint?: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{currency}</span>
        <Input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className="num pl-11 text-right" />
      </div>
      {hint}
    </div>
  );
}

/** Rate, payment and kind of a card or loan (editors of the account). */
export function DebtDetailsDialog({ debt, open, onOpenChange }: { debt: DebtDialogAccount; open: boolean; onOpenChange: (o: boolean) => void }) {
  const d = debt.details;
  const [kind, setKind] = useState<DebtKind>(debt.kind);
  const [apr, setApr] = useState(d ? aprInputText(d.aprMilli) : "");
  const [payment, setPayment] = useState(d && d.paymentCents ? centsToDecimalString(d.paymentCents) : "");
  const [escrow, setEscrow] = useState(d?.escrowCents ? centsToDecimalString(d.escrowCents) : "");
  const [paidInFull, setPaidInFull] = useState(!!d?.paidInFull);
  const [introApr, setIntroApr] = useState(d?.introAprMilli != null ? aprInputText(d.introAprMilli) : "");
  const [introThrough, setIntroThrough] = useState(d?.introThrough ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const card = kind === "card";
  const skipTerms = card && paidInFull;
  const aprMilli = parseApr(apr);
  const paymentCents = payment.trim() ? parseMoneyToCents(payment) : null;
  const interest = aprMilli != null && debt.owedCents > 0 ? monthlyInterest(debt.owedCents, aprMilli) : null;
  const introMilli = card && introApr.trim() ? parseApr(introApr) : null;
  // Never paid off at this payment (an intro rate counted): what the warning says, not just this month's math.
  const short = neverPaidOff();

  function neverPaidOff() {
    if (skipTerms || aprMilli == null || paymentCents == null || debt.owedCents <= 0) return false;
    const intro = introMilli != null && isISOMonth(introThrough) ? { introAprMilli: introMilli, introThrough } : {};
    const plan = simulatePlan([{ id: debt.id, balanceCents: debt.owedCents, aprMilli, paymentCents, ...intro }], { order: null }, addMonths(currentMonth(), 1));
    return plan.debtFreeMonth === null;
  }
  const money = (c: number) => formatCents(c, { currency: debt.currency });

  function save() {
    setError(null);
    const rate = skipTerms && !apr.trim() ? 0 : aprMilli;
    if (rate == null) return setError("Type the rate as a percentage, e.g. 6.875 (at most 3 decimals, 0–100).");
    const pay = skipTerms && !payment.trim() ? 0 : paymentCents;
    if (pay == null || pay < 0) return setError(`Type the ${paymentLabel(kind).toLowerCase()} as an amount, e.g. 350.`);
    const esc = kind === "mortgage" && escrow.trim() ? parseMoneyToCents(escrow) : null;
    if (kind === "mortgage" && escrow.trim() && (esc == null || esc < 0)) return setError("Type the escrow as an amount, or leave it empty.");
    const wantsIntro = card && !skipTerms && (introApr.trim() !== "" || introThrough !== "");
    const intro = wantsIntro ? parseApr(introApr) : null;
    if (wantsIntro && (intro == null || !introThrough)) return setError("Give the intro rate and the last month it applies, or leave both empty.");
    startTransition(async () => {
      const res = await callAction(() => saveDebtDetailsAction({
        accountId: debt.id,
        details: {
          kind,
          aprMilli: rate,
          paymentCents: pay,
          escrowCents: esc,
          introAprMilli: wantsIntro ? intro : null,
          introThrough: wantsIntro ? introThrough : null,
          paidInFull: card ? paidInFull : false,
        },
      }));
      if (res.ok) {
        toast.success(`Saved the details of ${debt.name}.`);
        onOpenChange(false);
      } else setError(res.error);
    });
  }

  function clear() {
    startTransition(async () => {
      const res = await callAction(() => clearDebtDetailsAction({ accountId: debt.id }));
      if (res.ok) {
        toast.success(`Removed the details of ${debt.name}.`);
        onOpenChange(false);
      } else setError(res.error);
    });
  }

  const hint = debt.hint;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Debt details {pending && <Spinner className="size-3.5" />}
          </DialogTitle>
          <DialogDescription>
            {debt.name}
            {debt.institution ? ` · ${debt.institution}` : ""}
            {debt.mask ? ` ···· ${debt.mask}` : ""}
            {debt.owedCents > 0 && <> · {money(debt.owedCents)} owed</>}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="debt-kind">Kind</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as DebtKind)}>
              <SelectTrigger id="debt-kind" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DEBT_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {DEBT_KIND_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {card && (
            <label className="flex items-start justify-between gap-4 rounded-lg border border-hairline p-3">
              <span className="grid gap-0.5 text-sm">
                <span className="font-medium">Paid in full every month</span>
                <span className="text-xs text-muted-foreground">No interest, so it stays out of payoff plans.</span>
              </span>
              <Switch checked={paidInFull} onCheckedChange={setPaidInFull} />
            </label>
          )}

          {!skipTerms && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="debt-apr">Interest rate (APR)</Label>
                  <div className="relative">
                    <Input id="debt-apr" inputMode="decimal" value={apr} onChange={(e) => setApr(e.target.value)} className="num pr-7 text-right" placeholder="0" />
                    <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                  </div>
                </div>
                <MoneyField id="debt-payment" label={paymentLabel(kind)} value={payment} onChange={setPayment} currency={debt.currency} />
              </div>
              {kind === "heloc" && (
                <p className="-mt-2 text-xs text-muted-foreground">
                  A variable rate: plans use the rate you enter, so update it when your lender changes it. A minimum that covers only
                  the interest (a draw period) never pays it off on its own; a plan pays it down with your extra and with payments
                  freed by other debts.
                </p>
              )}
              {hint && (
                <p className="-mt-2 text-xs text-muted-foreground">
                  {hint.kind === "payments" ? "You paid about " : "The balance fell about "}
                  <span className="num">{money(hint.monthlyCents)}</span> a month over the last {hint.months} months
                  {hint.kind === "paydown" && " (payments minus interest)"}
                  {hint.kind === "payments" && kind === "mortgage" && " (with escrow, if your lender collects it)"}.{" "}
                  {hint.kind === "payments" && (
                    <button type="button" className="text-foreground underline-offset-2 hover:underline" onClick={() => setPayment(centsToDecimalString(hint.monthlyCents))}>
                      Use it
                    </button>
                  )}
                </p>
              )}
              {interest != null && (interest > 0 || short) && (
                <p className={short ? "-mt-2 flex gap-1.5 text-xs text-warning" : "-mt-2 text-xs text-muted-foreground"}>
                  {short && <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />}
                  <span>
                    At this rate about <span className="num">{money(interest)}</span> of interest builds up this month
                    {short ? ": a payment that small never pays it off." : "."}
                  </span>
                </p>
              )}
              {kind === "mortgage" && (
                <MoneyField
                  id="debt-escrow"
                  label="Escrow (optional)"
                  value={escrow}
                  onChange={setEscrow}
                  currency={debt.currency}
                  hint={<p className="text-xs text-muted-foreground">Taxes and insurance collected with the payment. Shown with the bill, never counted against the balance.</p>}
                />
              )}
              {card && (
                <div className="grid gap-1.5">
                  <span className="text-sm font-medium">Intro rate (optional)</span>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="relative">
                      <Input aria-label="Intro rate" inputMode="decimal" value={introApr} onChange={(e) => setIntroApr(e.target.value)} className="num pr-7 text-right" placeholder="0" />
                      <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                    </div>
                    <Input aria-label="Last month at the intro rate" type="month" value={introThrough} onChange={(e) => setIntroThrough(e.target.value)} className="num" />
                  </div>
                  <p className="text-xs text-muted-foreground">Charged through the month you pick, then the regular rate.</p>
                </div>
              )}
            </>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {d ? (
            <Button variant="ghost" className="text-muted-foreground" disabled={pending} onClick={clear}>
              Remove details
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              Cancel
            </Button>
            <Button onClick={save} disabled={pending}>
              Save
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
