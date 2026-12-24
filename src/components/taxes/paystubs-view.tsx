"use client";

import { CircleAlert, CircleCheck, Copy, FileUp, FolderSync, MoreHorizontal, Pencil, PenLine, RefreshCw, Settings2, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { EmptyReport, StatTile } from "@/components/reports/stat-tile";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { addEarningsAction, checkPaperlessAction, deletePaystubAction, rereadPaperlessAction } from "@/lib/actions/paystubs";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { EmployerYear, PaystubsPageData, PaystubView } from "@/lib/data/paystubs";
import { dayLabel, formatDateShort, formatRelativeTime } from "@/lib/dates";
import { knownEmployerName, samePaystub, sameStubReadAgain, type ExpectedW2, type RetirementStatus } from "@/lib/finance/paystubs";
import { PdfReadError, readPdfLines } from "@/lib/import/pdf-text";
import { parsePaystub, paystubLinesFromPdf, type PaystubEarning } from "@/lib/import/paystub";
import { sha256Hex } from "@/lib/import/sha256";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { PaperlessDialog } from "./paperless-dialog";
import { blankDraft, PaystubDialog, type PaystubDraft } from "./paystub-dialog";
import { TaxYearFilter } from "./tax-year-filter";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FIRST_STUBS = 8;

export function PaystubsView({ data, currency, defaultYear }: { data: PaystubsPageData; currency: string; defaultYear: number }) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [queue, setQueue] = useState<PaystubDraft[] | null>(null);
  const [paperlessOpen, setPaperlessOpen] = useState(false);
  const [deleting, setDeleting] = useState<PaystubView | null>(null);
  const [reading, setReading] = useState(false);
  const [checking, startChecking] = useTransition();
  const [rereading, startRereading] = useTransition();
  const employers = data.known.map((k) => k.employer);

  /**
   * Read PDFs in the browser. A file already added is read again as an edit of its stub (to compare
   * with what was saved), and so is one of a stub saved with another pay date or net pay (an earlier
   * reading had it wrong); a file with the same pay as a stub already here (its Paperless copy) is
   * skipped, and so is one already added when several are picked at once. A stub saved before its
   * earnings lines were kept gets them from its file, without a review.
   */
  async function readFiles(files: FileList | null) {
    if (!files?.length) return;
    setReading(true);
    const drafts: PaystubDraft[] = [];
    const copies: string[] = [];
    const fills: { id: string; earnings: PaystubEarning[] }[] = [];
    let twice = 0;
    try {
      for (const file of Array.from(files)) {
        if (file.size > MAX_FILE_BYTES) {
          toast.error(`${file.name} is larger than 20 MB.`);
          continue;
        }
        const buf = await file.arrayBuffer();
        const sourceRef = `file:${await sha256Hex(buf)}`;
        if (drafts.some((d) => d.sourceRef === sourceRef)) {
          twice++;
          continue;
        }
        const sameFile = data.known.find((k) => k.sourceRef === sourceRef);
        try {
          const p = parsePaystub(paystubLinesFromPdf(await readPdfLines(buf)));
          const key = { payDate: p.payDate, net: p.figures.net.current, gross: p.figures.gross.current };
          const here = data.known.find((k) => samePaystub(key, k));
          if (here && !here.hasEarnings && p.earnings.length && (!sameFile || files.length > 1)) {
            if (!fills.some((f) => f.id === here.id)) fills.push({ id: here.id, earnings: p.earnings });
            continue;
          }
          const copyOf = sameFile && files.length === 1 ? null : here;
          if (copyOf || drafts.some((d) => samePaystub(key, { payDate: d.payDate, net: d.figures.net.current, gross: d.figures.gross.current }))) {
            copies.push(copyOf ? `${file.name} (same pay as the ${copyOf.employer} stub of ${formatDateShort(copyOf.payDate)})` : file.name);
            continue;
          }
          const period = { ...p, gross: p.figures.gross.current, grossYtd: p.figures.gross.ytd, untaxed: p.figures.untaxed.current };
          const saved = sameFile ?? data.known.find((k) => sameStubReadAgain(period, k));
          drafts.push({
            id: saved?.id,
            sourceRef,
            title: file.name.slice(0, 200),
            employer: saved ? saved.employer : p.employer && knownEmployerName(p.employer, employers),
            payDate: p.payDate,
            periodStart: p.periodStart,
            periodEnd: p.periodEnd,
            figures: p.figures,
            deposits: p.deposits,
            earnings: p.earnings,
            origin: sameFile
              ? `Already added: read again from ${file.name}, so you can compare and save the changes`
              : saved
                ? `Already here as paid ${formatDateShort(saved.payDate)}${saved.net === null ? "" : `, net pay ${formatCents(saved.net, { currency })}`}. Read again from ${file.name}: save to correct it`
                : p.found
                  ? `Read from ${file.name}`
                  : `Nothing recognisable in ${file.name}: type the figures in`,
          });
        } catch (e) {
          const msg =
            e instanceof PdfReadError
              ? /scanned/.test(e.message)
                ? "has no readable text (it's a scanned image): type it in, or let Paperless read it."
                : e.message
              : "couldn't be read.";
          toast.error(`${file.name} ${msg}`);
        }
      }
    } finally {
      setReading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
    if (twice) toast.info(`${twice} ${twice === 1 ? "file was" : "files were"} picked twice.`);
    if (copies.length) {
      const more = copies.length - 3;
      toast.info(`Already here, skipped: ${copies.slice(0, 3).join("; ")}${more > 0 ? ` and ${more} more` : ""}.`, { duration: 8000 });
    }
    if (fills.length) {
      const res = await callAction(() => addEarningsAction({ items: fills }));
      if (!res.ok) toast.error(res.error);
      else if (res.data.added) {
        toast.success(`${res.data.added} ${res.data.added === 1 ? "paystub" : "paystubs"} already here now ${res.data.added === 1 ? "has its" : "have their"} earnings lines, for your pay history.`);
        router.refresh();
      }
    }
    if (drafts.length) setQueue(drafts);
  }

  function checkPaperless() {
    startChecking(async () => {
      const res = await callAction(() => checkPaperlessAction(), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      const { drafts, more, copies } = res.data;
      if (copies) toast.info(`${copies} ${copies === 1 ? "document is a copy" : "documents are copies"} of a paystub already here (same pay date and net pay): skipped.`);
      if (!drafts.length) {
        toast.success("Nothing new in Paperless.");
        router.refresh();
        return;
      }
      if (more) toast.info(`Showing the newest ${drafts.length}; check again after these for more.`);
      setQueue(
        drafts.map((d) => ({
          sourceRef: d.sourceRef,
          title: d.title || null,
          employer: d.parsed.employer,
          payDate: d.parsed.payDate,
          periodStart: d.parsed.periodStart,
          periodEnd: d.parsed.periodEnd,
          figures: d.parsed.figures,
          deposits: d.parsed.deposits,
          earnings: d.parsed.earnings,
          origin: `From Paperless: ${d.title || d.sourceRef}`,
        })),
      );
    });
  }

  function reread(s: PaystubView) {
    startRereading(async () => {
      const res = await callAction(() => rereadPaperlessAction({ id: s.id }), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      const d = res.data;
      setQueue([
        {
          id: s.id,
          sourceRef: null,
          title: s.title,
          employer: s.employer,
          payDate: d.parsed.payDate ?? s.payDate,
          periodStart: d.parsed.periodStart ?? s.periodStart,
          periodEnd: d.parsed.periodEnd ?? s.periodEnd,
          figures: d.parsed.figures,
          deposits: d.parsed.deposits.length ? d.parsed.deposits : d.savedDeposits,
          earnings: d.parsed.earnings,
          origin: `Read again from Paperless: ${d.title || "the document"}. Compare with what you saved`,
        },
      ]);
    });
  }

  const edit = (s: PaystubView) =>
    setQueue([
      {
        id: s.id,
        sourceRef: null,
        title: s.title,
        employer: s.employer,
        payDate: s.payDate,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        figures: s.figures,
        deposits: s.depositSplit,
      },
    ]);

  return (
    <>
      <TaxYearFilter
        year={data.year}
        years={data.years}
        defaultYear={defaultYear}
        summary={`Just for you · ${data.totals.count} ${data.totals.count === 1 ? "paystub" : "paystubs"} in ${data.year}`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input ref={fileInput} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => readFiles(e.target.files)} />
        <Button size="sm" onClick={() => fileInput.current?.click()} disabled={reading}>
          {reading ? <Spinner /> : <FileUp />} Add PDFs
        </Button>
        <Button size="sm" variant="outline" onClick={() => setQueue([blankDraft()])}>
          <PenLine /> Type one in
        </Button>
        {data.paperless ? (
          <>
            <Button size="sm" variant="outline" onClick={checkPaperless} disabled={checking}>
              {checking ? <Spinner /> : <FolderSync />} Check Paperless
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Paperless settings" onClick={() => setPaperlessOpen(true)}>
              <Settings2 />
            </Button>
            {data.paperless.lastCheckedAt && (
              <span className="text-xs text-muted-foreground">checked {formatRelativeTime(data.paperless.lastCheckedAt)}</span>
            )}
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setPaperlessOpen(true)}>
            <FolderSync /> Link Paperless
          </Button>
        )}
      </div>

      <p className="mb-4 text-xs text-muted-foreground">
        Paystubs are yours alone: nobody else in the household sees them. A PDF is read in your browser and only the figures are kept.
      </p>

      {data.employers.length ? (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <StatTile label="Gross pay" sub={`on ${data.totals.count} ${data.totals.count === 1 ? "stub" : "stubs"}`}>
              <Money cents={data.totals.gross} currency={currency} hideCents />
            </StatTile>
            <StatTile label="Taxes withheld" sub="federal, state, local, Social Security, Medicare">
              <Money cents={data.totals.withheld} currency={currency} hideCents />
            </StatTile>
            <StatTile label="Net pay" sub="what was deposited" className="col-span-2 sm:col-span-1">
              <Money cents={data.totals.net} currency={currency} hideCents />
            </StatTile>
          </div>
          {data.employers.map((e) => (
            <EmployerCard key={e.employer} group={e} currency={currency} onEdit={edit} onReread={reread} rereading={rereading} onDelete={setDeleting} />
          ))}
        </div>
      ) : (
        <EmptyReport>
          No paystubs in {data.year} yet. Add the PDFs your payroll provider gives you{data.paperless ? ", check Paperless" : ""} or type one in.
        </EmptyReport>
      )}

      {queue && <PaystubDialog queue={queue} currency={currency} onClose={() => setQueue(null)} />}
      {paperlessOpen && <PaperlessDialog link={data.paperless} onClose={() => setPaperlessOpen(false)} />}
      {deleting && <DeletePaystub stub={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

function EmployerCard({
  group,
  currency,
  onEdit,
  onReread,
  rereading,
  onDelete,
}: {
  group: EmployerYear;
  currency: string;
  onEdit: (s: PaystubView) => void;
  onReread: (s: PaystubView) => void;
  rereading: boolean;
  onDelete: (s: PaystubView) => void;
}) {
  const money = (c: number | null) => (c === null ? "—" : formatCents(c, { currency }));
  const [all, setAll] = useState(false);
  const shown = all ? group.stubs : group.stubs.slice(0, FIRST_STUBS);
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">{group.employer}</CardTitle>
        <CardDescription>
          {group.stubs.length} {group.stubs.length === 1 ? "paystub" : "paystubs"}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 px-0">
        <div className="@container">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-hairline text-xs text-muted-foreground">
                <th className="px-4 py-1.5 text-left font-normal">Paid</th>
                <th className="px-2 py-1.5 text-right font-normal">Gross</th>
                <th className="hidden px-2 py-1.5 text-right font-normal @2xl:table-cell">Withheld</th>
                <th className="px-2 py-1.5 text-right font-normal">Net</th>
                <th className="hidden px-2 py-1.5 text-left font-normal @2xl:table-cell">Deposit</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {shown.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2 align-top">
                    <span className="num">{dayLabel(s.payDate)}</span>
                    {s.duplicate && (
                      <span className="flex items-center gap-1 text-[11px] text-warning">
                        <Copy className="size-3 shrink-0" /> same pay as another stub: delete one
                      </span>
                    )}
                    <span className="block text-[11px] text-muted-foreground @2xl:hidden">
                      <DepositNote stub={s} currency={currency} />
                    </span>
                  </td>
                  <td className="num px-2 py-2 text-right align-top">{money(s.figures.gross.current)}</td>
                  <td className="num hidden px-2 py-2 text-right align-top @2xl:table-cell">{formatCents(s.withheldCents, { currency })}</td>
                  <td className="num px-2 py-2 text-right align-top">
                    <span className="inline-flex items-center gap-1">
                      {s.unaccountedCents !== null && s.unaccountedCents !== 0 && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <CircleAlert className="size-3.5 text-muted-foreground" aria-label="Doesn't add up" />
                          </TooltipTrigger>
                          <TooltipContent>
                            {s.unaccountedCents > 0
                              ? `${formatCents(s.unaccountedCents, { currency })} of deductions isn't on a line here`
                              : "The lines come to more than gross minus net: edit it, or read it again"}
                          </TooltipContent>
                        </Tooltip>
                      )}
                      {money(s.figures.net.current)}
                    </span>
                  </td>
                  <td className="hidden px-2 py-2 align-top text-xs text-muted-foreground @2xl:table-cell">
                    <DepositNote stub={s} currency={currency} />
                  </td>
                  <td className="pr-2 align-top">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Paystub paid ${formatDateShort(s.payDate)}`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => onEdit(s)}>
                          <Pencil /> Edit…
                        </DropdownMenuItem>
                        {s.source === "paperless" && (
                          <DropdownMenuItem disabled={rereading} onSelect={() => onReread(s)}>
                            <RefreshCw /> Read again from Paperless…
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => onDelete(s)}>
                          <Trash2 /> Delete…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length < group.stubs.length && (
            <Button variant="ghost" size="sm" className="ml-2 mt-1" onClick={() => setAll(true)}>
              Show all {group.stubs.length}
            </Button>
          )}
        </div>

        {group.gaps.length > 0 && (
          <ul className="grid gap-1 px-4 text-xs text-muted-foreground">
            {group.gaps.map((g) => (
              <li key={`${g.after}-${g.before}`} className="flex items-start gap-1.5">
                <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" />
                {formatCents(g.grossCents, { currency })} of gross pay{" "}
                {g.after ? `between ${formatDateShort(g.after)} and ${formatDateShort(g.before)}` : `before ${formatDateShort(g.before)}`} isn&apos;t
                on a stub here (the year to date counts it).
              </li>
            ))}
          </ul>
        )}

        {group.retirement && <RetirementLine status={group.retirement} currency={currency} />}

        {group.w2 && <W2Box w2={group.w2} currency={currency} />}
      </CardContent>
    </Card>
  );
}

/** Where the net pay went: each part of it and the deposit it became (or that none was found). */
function DepositNote({ stub, currency }: { stub: PaystubView; currency: string }) {
  if (stub.figures.net.current === null && !stub.depositSplit.length) return <span>no net pay</span>;
  if (stub.beforeHistory) return <span>before your bank history here</span>;
  if (!stub.deposits.length) {
    return (
      <span className="flex items-center gap-1">
        <CircleAlert className="size-3 shrink-0" /> no matching deposit
      </span>
    );
  }
  const one = stub.deposits.length === 1;
  return (
    <ul className="grid gap-0.5">
      {stub.deposits.map((d, i) => {
        const account = d.last4 ? `••${d.last4}` : null;
        return (
          <li key={i} className="flex items-start gap-1">
            {d.match ? (
              <CircleCheck className="mt-px size-3 shrink-0 text-inflow" />
            ) : (
              <CircleAlert className={cn("mt-px size-3 shrink-0", !d.beforeHistory && "text-warning")} />
            )}
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {!one && <span className="num">{formatCents(d.amountCents, { currency })} </span>}
              {d.match
                ? `${one ? "" : "to "}${d.match.accountName}, ${dayLabel(d.match.date)}`
                : `${one ? `${formatCents(d.amountCents, { currency })} ` : ""}to ${account ?? "an account"}: ${d.beforeHistory ? "before its history here" : `no deposit found${account ? " (is that account here?)" : ""}`}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The 401(k) against the year's limit. */
function RetirementLine({ status, currency }: { status: RetirementStatus; currency: string }) {
  const all = status.deferredCents + status.elsewhereCents;
  const so = formatCents(status.deferredCents, { currency }) + (status.elsewhereCents ? ` here and ${formatCents(status.elsewhereCents, { currency })} at other jobs` : "");
  const limit = status.limitCents === null ? null : formatCents(status.limitCents, { currency });
  let text: string;
  if (status.maxed) {
    const over = all - status.limitCents!;
    text =
      `401(k) maxed for ${status.year}: ${so} of the ${limit} limit` +
      (status.reachedOn ? `, reached on the ${formatDateShort(status.reachedOn)} stub` : "") +
      (over > 0 ? ` (${formatCents(over, { currency })} over it)` : "") +
      ". Nothing more comes out of pay this year, so the rest of the year's checks are larger.";
  } else if (limit) {
    text = `401(k) so far in ${status.year}: ${so} of the ${limit} limit (${formatCents(status.limitCents! - all, { currency })} to go).`;
    if (status.stopped) text += " The latest stub takes none.";
  } else {
    text = `401(k) so far in ${status.year}: ${so}.${status.stopped ? " The latest stub takes none: the year's limit may be reached." : ""}`;
  }
  return (
    <p className="mx-4 flex items-start gap-1.5 text-xs text-muted-foreground">
      {status.maxed ? <CircleCheck className="mt-px size-3.5 shrink-0 text-inflow" /> : <CircleAlert className="mt-px size-3.5 shrink-0" />}
      <span>
        {text}{" "}
        <Link href="/taxes/contributions" className="underline underline-offset-2">
          401(k) &amp; HSA
        </Link>
      </span>
    </p>
  );
}

const W2_BOXES: { label: string; value: (w: ExpectedW2) => number }[] = [
  { label: "1 Wages", value: (w) => w.wages },
  { label: "2 Federal tax withheld", value: (w) => w.federal },
  { label: "3 Social Security wages", value: (w) => w.socialSecurityWages },
  { label: "4 Social Security tax", value: (w) => w.socialSecurity },
  { label: "5 Medicare wages", value: (w) => w.medicareWages },
  { label: "6 Medicare tax", value: (w) => w.medicare },
  { label: "17 State tax", value: (w) => w.state },
  { label: "19 Local tax", value: (w) => w.local },
];

function W2Box({ w2, currency }: { w2: ExpectedW2; currency: string }) {
  const hsa = w2.hsa + w2.employerHsa;
  const extras = [
    w2.imputed ? `C ${formatCents(w2.imputed, { currency })} (if the imputed income is group-term life)` : null,
    w2.retirement ? `D ${formatCents(w2.retirement, { currency })}` : null,
    w2.roth ? `AA ${formatCents(w2.roth, { currency })}` : null,
    hsa ? `W ${formatCents(hsa, { currency })}${w2.employerHsa ? " (yours and your employer's)" : " + your employer's share, if any"}` : null,
  ].filter(Boolean);
  return (
    <div className="mx-4 rounded-lg border border-hairline p-3">
      <p className="text-sm font-medium">What the W-2 should show</p>
      <p className="mb-2 text-xs text-muted-foreground">
        {w2.basis === "ytd"
          ? `From the year to date on the ${formatDateShort(w2.asOf)} stub.`
          : "These stubs print no year to date, so their figures are added up."}{" "}
        Compare with the form when it comes; the employer&apos;s W-2 is what you file.
      </p>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {W2_BOXES.filter((b) => b.value(w2) !== 0 || b.label.startsWith("1 ") || b.label.startsWith("2 ")).map((b) => (
          <div key={b.label} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{b.label}</dt>
            <dd className="num">{formatCents(b.value(w2), { currency })}</dd>
          </div>
        ))}
      </dl>
      {extras.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Box 12: {extras.join(" · ")}</p>}
      <p className="mt-2 text-[11px] text-muted-foreground">
        {w2.ssWageBase
          ? `Social Security wages stop at the year's wage base (${formatCents(w2.ssWageBase, { currency })}). `
          : "Social Security wages stop at the year's wage base. "}
        Pre-tax health, dental, vision and other benefits are taken as section 125, and the employer&apos;s HSA money is left out of wages.
        Pay the stub excludes from taxable wages is left out of box 1, and out of boxes 3 and 5 unless the Medicare withheld shows it was taxed.
      </p>
    </div>
  );
}

function DeletePaystub({ stub, onClose }: { stub: PaystubView; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this paystub?</AlertDialogTitle>
          <AlertDialogDescription>
            {stub.employer}, paid {formatDateShort(stub.payDate)}. Its figures go
            {stub.source === "upload"
              ? "; you can add the PDF again later."
              : stub.source === "paperless"
                ? "; it comes back the next time you check Paperless while it still has the tag."
                : "."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              startTransition(async () => {
                const res = await callAction(() => deletePaystubAction({ id: stub.id }));
                if (!res.ok) return void toast.error(res.error);
                toast.success("Paystub deleted.");
                router.refresh();
                onClose();
              });
            }}
          >
            {pending && <Spinner />} Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

