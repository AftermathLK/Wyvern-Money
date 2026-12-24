"use client";

import { ChevronDown, CircleAlert, CircleCheck, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { savePaystubAction } from "@/lib/actions/paystubs";
import { callAction } from "@/lib/call-action";
import { PAYROLL_LIMITS } from "@/lib/finance/paystubs";
import {
  emptyFigures,
  PAYSTUB_FIELD_LABELS,
  PAYSTUB_FIELDS,
  PAYSTUB_GROUPS,
  unaccountedCents,
  type PaystubDepositLine,
  type PaystubEarning,
  type PaystubField,
  type PaystubFigures,
} from "@/lib/import/paystub";
import { centsToDecimalString, formatCents, parseMoneyToCents, sumCents, type Cents } from "@/lib/money";
import { cn } from "@/lib/utils";

/** One paystub to review: read from a PDF or Paperless, typed in, or one already saved (`id`). */
export interface PaystubDraft {
  id?: string;
  sourceRef: string | null;
  title: string | null;
  employer: string | null;
  payDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  figures: PaystubFigures;
  /** Where the net pay went, when it was split between accounts. */
  deposits: PaystubDepositLine[];
  /** The earnings box's lines, when it was read from a file (kept for the pay history). */
  earnings?: PaystubEarning[];
  /** Where it came from, shown under the title ("Read from march.pdf"). */
  origin?: string;
}

export const blankDraft = (): PaystubDraft => ({
  sourceRef: null,
  title: null,
  employer: null,
  payDate: null,
  periodStart: null,
  periodEnd: null,
  figures: emptyFigures(),
  deposits: [],
});

type Texts = Record<PaystubField, { current: string; ytd: string }>;
type DepositText = { last4: string; amount: string };

const toText = (c: Cents | null) => (c === null ? "" : centsToDecimalString(c));
const MONEY_TEXT = /^\$?\s*[\d,]*(\.\d{0,2})?$/;
/** Lines always shown; the rest show when the stub has them, or on request. */
const ALWAYS: readonly PaystubField[] = ["gross", "net", "federal", "state", "socialSecurity", "medicare", "retirement", "medical"];

function textsOf(f: PaystubFigures): Texts {
  return Object.fromEntries(PAYSTUB_FIELDS.map((k) => [k, { current: toText(f[k].current), ytd: toText(f[k].ytd) }])) as Texts;
}

const moneyOf = (s: string): Cents | null => (MONEY_TEXT.test(s.trim()) ? parseMoneyToCents(s.trim()) : null);

/** Typed amounts as figures; a field that isn't a plain non-negative amount is reported by name. */
function figuresOf(t: Texts): { figures: PaystubFigures; bad: PaystubField | null } {
  const figures = emptyFigures();
  for (const k of PAYSTUB_FIELDS) {
    for (const part of ["current", "ytd"] as const) {
      const s = t[k][part].trim();
      if (!s) continue;
      const cents = moneyOf(s);
      if (cents === null || cents < 0) return { figures, bad: k };
      figures[k][part] = cents;
    }
  }
  return { figures, bad: null };
}

/** Typed deposit lines; blank lines are dropped, a bad one is reported. */
function depositsOf(rows: DepositText[]): { deposits: PaystubDepositLine[]; bad: string | null } {
  const deposits: PaystubDepositLine[] = [];
  for (const r of rows) {
    if (!r.last4.trim() && !r.amount.trim()) continue;
    const cents = moneyOf(r.amount);
    if (cents === null || cents <= 0) return { deposits, bad: "Each deposit needs an amount like 1234.56." };
    const last4 = r.last4.trim();
    if (last4 && !/^\d{2,4}$/.test(last4)) return { deposits, bad: "Type the account's last two to four digits." };
    deposits.push({ last4: last4 || null, cents });
  }
  return { deposits, bad: null };
}

/**
 * Review paystubs one after another. Each is saved on its own (nothing is stored before Save);
 * Skip moves on without saving.
 */
export function PaystubDialog({ queue, currency, onClose }: { queue: PaystubDraft[]; currency: string; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const draft = queue[index];
  if (!draft) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-[calc(100%-1rem)] overflow-y-auto sm:max-w-xl">
        <PaystubForm
          key={index}
          draft={draft}
          position={queue.length > 1 ? `${index + 1} of ${queue.length}` : null}
          currency={currency}
          onNext={() => (index + 1 < queue.length ? setIndex(index + 1) : onClose())}
          last={index + 1 >= queue.length}
        />
      </DialogContent>
    </Dialog>
  );
}

/** A note on the 401(k) against the year's limit, when the stub shows it at (or reaching) the limit. */
function retirementNote(f: PaystubFigures, payDate: string, currency: string): string | null {
  const limit = PAYROLL_LIMITS[Number(payDate.slice(0, 4))]?.deferral;
  const ytd = (f.retirement.ytd ?? 0) + (f.roth.ytd ?? 0);
  if (!limit || ytd < limit) return null;
  const now = (f.retirement.current ?? 0) + (f.roth.current ?? 0);
  const year = payDate.slice(0, 4);
  return now
    ? `This stub takes the 401(k) to ${formatCents(ytd, { currency })}, the ${year} limit (${formatCents(limit, { currency })}): later stubs this year should take none.`
    : `The 401(k) is at the ${year} limit (${formatCents(limit, { currency })}), so nothing came out this period.`;
}

function PaystubForm({
  draft,
  position,
  currency,
  onNext,
  last,
}: {
  draft: PaystubDraft;
  position: string | null;
  currency: string;
  onNext: () => void;
  last: boolean;
}) {
  const router = useRouter();
  const [employer, setEmployer] = useState(draft.employer ?? "");
  const [payDate, setPayDate] = useState(draft.payDate ?? "");
  const [periodStart, setPeriodStart] = useState(draft.periodStart ?? "");
  const [periodEnd, setPeriodEnd] = useState(draft.periodEnd ?? "");
  const [texts, setTexts] = useState<Texts>(() => textsOf(draft.figures));
  const [depositRows, setDepositRows] = useState<DepositText[]>(() =>
    draft.deposits.map((d) => ({ last4: d.last4 ?? "", amount: centsToDecimalString(d.cents) })),
  );
  const [shown] = useState(() => new Set(PAYSTUB_FIELDS.filter((k) => ALWAYS.includes(k) || draft.figures[k].current !== null || draft.figures[k].ytd !== null)));
  const [all, setAll] = useState(false);
  const [pending, startTransition] = useTransition();

  const { figures, bad } = useMemo(() => figuresOf(texts), [texts]);
  const deposits = useMemo(() => depositsOf(depositRows), [depositRows]);
  const rest = bad ? null : unaccountedCents(figures);
  const hidden = PAYSTUB_FIELDS.filter((k) => !shown.has(k));
  const visible = (k: PaystubField) => all || shown.has(k);
  const depositSum = sumCents(deposits.deposits.map((d) => d.cents));
  const retirement = payDate && !bad ? retirementNote(figures, payDate, currency) : null;

  const setText = (k: PaystubField, part: "current" | "ytd", v: string) => setTexts((t) => ({ ...t, [k]: { ...t[k], [part]: v } }));
  const setDeposit = (i: number, part: keyof DepositText, v: string) => setDepositRows((rows) => rows.map((r, j) => (j === i ? { ...r, [part]: v } : r)));

  function save() {
    if (bad) return void toast.error(`${PAYSTUB_FIELD_LABELS[bad]}: type an amount like 1234.56.`);
    if (deposits.bad) return void toast.error(deposits.bad);
    if (!payDate) return void toast.error("Add the pay date.");
    startTransition(async () => {
      const res = await callAction(() => savePaystubAction({
        id: draft.id,
        employer,
        payDate,
        periodStart: periodStart || null,
        periodEnd: periodEnd || null,
        sourceRef: draft.sourceRef,
        title: draft.title,
        figures,
        deposits: deposits.deposits,
        earnings: draft.earnings,
      }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(draft.id ? "Paystub saved." : `${employer} paystub added.`);
      router.refresh();
      onNext();
    });
  }

  const grid = "grid grid-cols-[minmax(0,1fr)_6.75rem_6.75rem] items-center gap-1.5 sm:gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_8rem]";

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {draft.id ? "Edit paystub" : draft.sourceRef ? "Check this paystub" : "Add a paystub"}
          {position && <span className="ml-2 text-sm font-normal text-muted-foreground">{position}</span>}
        </DialogTitle>
        <DialogDescription>
          {draft.origin ? `${draft.origin}. ` : ""}
          {draft.sourceRef && !draft.id ? "Check each figure against the stub: anything not found is blank." : "Only these figures are kept."}
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="ps-employer">Employer</Label>
            <Input id="ps-employer" value={employer} onChange={(e) => setEmployer(e.target.value)} maxLength={120} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ps-paydate">Pay date</Label>
            <Input id="ps-paydate" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="ps-start">Period from</Label>
              <Input id="ps-start" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ps-end">to</Label>
              <Input id="ps-end" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="grid gap-1" aria-label="Paystub figures" role="group">
          <div className={cn(grid, "text-xs text-muted-foreground")}>
            <span />
            <span>This period</span>
            <span>Year to date</span>
          </div>
          {PAYSTUB_GROUPS.map((g) => {
            const rows = g.fields.filter(visible);
            if (!rows.length) return null;
            return (
              <Fragment key={g.label ?? "pay"}>
                {g.label && (
                  <p className="mt-2 border-t border-hairline pt-2 text-xs font-medium text-muted-foreground">
                    {g.label}
                    {g.hint && <span className="font-normal"> · {g.hint}</span>}
                  </p>
                )}
                {rows.map((k) => (
                  <div key={k} className={grid}>
                    <span className={cn("text-sm leading-tight [overflow-wrap:anywhere] sm:truncate", (k === "gross" || k === "net") && "font-medium")}>
                      {PAYSTUB_FIELD_LABELS[k]}
                    </span>
                    {(["current", "ytd"] as const).map((part) => (
                      <Input
                        key={part}
                        inputMode="decimal"
                        aria-label={`${PAYSTUB_FIELD_LABELS[k]}, ${part === "current" ? "this period" : "year to date"}`}
                        className={cn("num h-8 px-2 text-right sm:px-3", bad === k && "border-destructive")}
                        value={texts[k][part]}
                        onChange={(e) => setText(k, part, e.target.value)}
                        placeholder="—"
                      />
                    ))}
                  </div>
                ))}
              </Fragment>
            );
          })}
          {hidden.length > 0 && (
            <Button variant="ghost" size="sm" className="mt-1 justify-self-start" onClick={() => setAll((a) => !a)}>
              <ChevronDown className={cn("transition-transform", all && "rotate-180")} />
              {all ? "Hide the empty lines" : `Show ${hidden.length} more lines`}
            </Button>
          )}
        </div>

        <div className="grid gap-1.5 border-t border-hairline pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Deposited to</span>
            <Button variant="ghost" size="sm" onClick={() => setDepositRows((r) => [...r, { last4: "", amount: "" }])} disabled={depositRows.length >= 8}>
              <Plus /> Add an account
            </Button>
          </div>
          {depositRows.length ? (
            <>
              {depositRows.map((r, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,1fr)_8rem_auto] items-center gap-2">
                  <Input
                    inputMode="numeric"
                    maxLength={4}
                    aria-label={`Deposit ${i + 1}: the account's last digits`}
                    placeholder="Account's last 4 digits"
                    className="h-8"
                    value={r.last4}
                    onChange={(e) => setDeposit(i, "last4", e.target.value.replace(/\D/g, ""))}
                  />
                  <Input
                    inputMode="decimal"
                    aria-label={`Deposit ${i + 1}: amount`}
                    className="num h-8 text-right"
                    placeholder="0.00"
                    value={r.amount}
                    onChange={(e) => setDeposit(i, "amount", e.target.value)}
                  />
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove deposit ${i + 1}`} onClick={() => setDepositRows((rows) => rows.filter((_, j) => j !== i))}>
                    <X />
                  </Button>
                </div>
              ))}
              {!deposits.bad && figures.net.current !== null && depositSum !== figures.net.current && (
                <p className="text-xs text-muted-foreground">
                  These add up to {formatCents(depositSum, { currency })}; the net pay is {formatCents(figures.net.current, { currency })}.
                </p>
              )}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">One deposit of the net pay. If your pay is split between accounts, add each one so both deposits are found.</p>
          )}
        </div>

        {retirement && (
          <p className="flex items-start gap-1.5 text-xs text-inflow">
            <CircleCheck className="mt-px size-3.5 shrink-0" />
            {retirement}
          </p>
        )}
        <p className={cn("flex items-start gap-1.5 text-xs", rest === 0 ? "text-inflow" : "text-muted-foreground")}>
          {rest === 0 ? <CircleCheck className="mt-px size-3.5 shrink-0" /> : <CircleAlert className="mt-px size-3.5 shrink-0" />}
          {rest === null
            ? "Add gross and net pay to check that the figures add up."
            : rest === 0
              ? "Gross pay less these lines is exactly the net pay."
              : rest > 0
                ? `${formatCents(rest, { currency })} of deductions isn't on a line here: put it under "Other after-tax" if the stub lists it, else check the figures.`
                : `The lines come to ${formatCents(-rest, { currency })} more than gross minus net: check the figures (an amount in the wrong column?).`}
        </p>
      </div>

      <DialogFooter className="gap-2">
        {!last && (
          <Button variant="ghost" onClick={onNext} disabled={pending}>
            Skip
          </Button>
        )}
        <Button onClick={save} disabled={pending || !employer.trim()}>
          {pending && <Spinner />} {last ? "Save" : "Save and next"}
        </Button>
      </DialogFooter>
    </>
  );
}
