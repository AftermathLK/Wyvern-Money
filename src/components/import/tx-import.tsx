"use client";

import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, Undo2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { CategoryPicker } from "@/components/transactions/category-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  commitTransactionsImportAction,
  previewTransactionsImportAction,
  saveImportProfileAction,
  undoImportAction,
} from "@/lib/actions/imports";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { ImportPageData } from "@/lib/data/imports";
import { dayLabel } from "@/lib/dates";
import type { ImportMapping } from "@/lib/db/schema/types";
import { cardSignsLookReversed, mapTransactions, MAX_IMPORT_ROWS, parseCsv, splitProblems, type Delimiter, type ImportTxRow } from "@/lib/import/csv";
import { randomId } from "@/lib/random-id";
import { cn } from "@/lib/utils";
import { BulkImport } from "./bulk-import";
import { PlanImport } from "./plan-import";
import { applyProfile as profileSetup, DEFAULT_OPTIONS, detectSetup, mappingReady, matchByName, type Options, type Setup } from "./mapping";
import { MappingEditor, ReversedSignsNote } from "./mapping-editor";
import { chosenRows, CoverageNote, NotSavedYet, ReviewLists, type Review } from "./review-lists";
import { FilePicker, type LoadedFile } from "./shared";

const SKIP = "__skip";

export function TxImport({ data }: { data: ImportPageData }) {
  const profiles = data.profiles.filter((p) => p.kind === "transactions");
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [bulk, setBulk] = useState<LoadedFile[] | null>(null);
  const [plans, setPlans] = useState<LoadedFile[] | null>(null);
  const [opts, setOpts] = useState<Options>(DEFAULT_OPTIONS);
  const [mapping, setMapping] = useState<ImportMapping>({ date: "", description: "" });
  const [accountId, setAccountId] = useState(data.accounts.length === 1 ? data.accounts[0].id : "");
  const [accountMap, setAccountMap] = useState<Record<string, string>>({});
  const [categoryMap, setCategoryMap] = useState<Record<string, string | null>>({});
  const [profileName, setProfileName] = useState("");
  const [saveProfile, setSaveProfile] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [result, setResult] = useState<{ batchId: string; imported: number; confirmed: number; skipped: number; transfers: number } | null>(null);
  /** The import's own id, one per preview: sent again after a lost answer, an import already saved is only confirmed. */
  const importId = useRef("");
  const [busy, startBusy] = useTransition();

  function applySetup(s: Setup) {
    setFile(s.file);
    setOpts(s.opts);
    setMapping(s.mapping);
    setProfileName(s.profileName);
    if (s.profile?.accountId && data.accounts.some((a) => a.id === s.profile!.accountId)) setAccountId(s.profile.accountId);
  }

  /** Several files: a retirement plan's statements import as its history, the rest as transactions. */
  function loadMany(files: LoadedFile[]) {
    const plan = files.filter((f) => f.plan);
    const rest = files.filter((f) => !f.plan);
    if (plan.length && rest.length) toast.info("Retirement plan statements import on their own: add the other files after.");
    if (plan.length) setPlans(plan);
    else setBulk(rest);
  }

  function load(f: LoadedFile) {
    setReview(null);
    setResult(null);
    setAccountMap({});
    setCategoryMap({});
    const s = detectSetup(f, profiles, opts);
    applySetup(s);
    if (s.profile) toast.success(`Applied your saved mapping “${s.profile.name}”.`);
  }

  function setDelimiter(d: Delimiter) {
    if (!file) return;
    setFile({ ...file, rows: parseCsv(file.text, d).rows, delimiter: d });
    setOpts((o) => ({ ...o, delimiter: d }));
  }

  const ready = !!file && mappingReady(mapping, opts);
  const mapped = useMemo(() => (ready && file ? mapTransactions(file.rows, mapping, opts) : null), [ready, file, mapping, opts]);

  const accountValues = useMemo(() => (mapping.account && mapped ? [...new Set(mapped.rows.map((r) => r.account ?? ""))].sort() : []), [mapping.account, mapped]);
  const categoryValues = useMemo(() => (mapping.category && mapped ? [...new Set(mapped.rows.map((r) => r.category).filter((c): c is string => !!c))].sort() : []), [mapping.category, mapped]);
  const accountFor = (v: string) => accountMap[v] ?? matchByName(data.accounts, v) ?? "";
  const categoryFor = (v: string) => (v in categoryMap ? categoryMap[v] : (matchByName(data.categoryOptions, v) ?? null));

  const importRows = useMemo<ImportTxRow[]>(() => {
    if (!mapped) return [];
    const out: ImportTxRow[] = [];
    for (const r of mapped.rows) {
      const acc = mapping.account ? accountFor(r.account ?? "") : accountId;
      if (!acc || acc === SKIP) continue;
      out.push({
        accountId: acc,
        date: r.date,
        description: r.description,
        amountCents: r.amountCents,
        categoryId: mapping.category && r.category ? categoryFor(r.category) : null,
        categoryText: r.category?.slice(0, 120) ?? null,
        notes: r.notes,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapped, mapping.account, mapping.category, accountId, accountMap, categoryMap, data.accounts, data.categoryOptions]);
  const unassigned = mapped ? mapped.rows.length - importRows.length : 0;

  function check() {
    if (!importRows.length) return void toast.error(mapping.account ? "Match the file's accounts to yours first." : "Choose the account to import into.");
    if (importRows.length > MAX_IMPORT_ROWS) return void toast.error(`Up to ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows per import — split the file.`);
    startBusy(async () => {
      const res = await callAction(() => previewTransactionsImportAction({ rows: importRows }), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      importId.current = randomId();
      setReview({ rows: importRows, matches: res.data.matches, known: res.data.known, coverage: res.data.coverage, forced: new Set(), dropped: new Set() });
    });
  }

  function commit() {
    if (!review || !file) return;
    const { rows: chosen, confirm } = chosenRows(review);
    if (!chosen.length && !confirm.length) return void toast.error("Nothing selected to import.");
    startBusy(async () => {
      if (saveProfile && profileName.trim()) {
        const saved = await callAction(() => saveImportProfileAction({
          name: profileName.trim(),
          kind: "transactions",
          accountId: mapping.account ? null : accountId || null,
          mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)) as ImportMapping,
          dateFormat: opts.dateFormat,
          amountMode: opts.amountMode,
          invertAmounts: opts.invertAmounts,
          hasHeader: opts.hasHeader,
          delimiter: opts.delimiter,
          decimalComma: opts.decimalComma,
        }));
        if (!saved.ok) toast.error(`Couldn't save the mapping: ${saved.error}`);
      }
      const res = await callAction(
        () =>
          commitTransactionsImportAction({
            importId: importId.current,
            rows: chosen,
            confirm,
            known: review.known,
            fileName: file.name,
            totalRows: (mapped?.rows.length ?? 0) + (mapped?.problems.length ?? 0),
          }),
        "No answer from the app, so this file may or may not be imported. Press Import again when you're back online: nothing is added twice.",
      );
      if (!res.ok) return void toast.error(res.error);
      setResult(res.data);
    });
  }

  function undo() {
    if (!result) return;
    startBusy(async () => {
      const res = await callAction(() => undoImportAction({ id: result.batchId }));
      if (!res.ok) return void toast.error(res.error);
      const { removed, restored } = res.data;
      toast.success(
        `Undone — removed ${removed} transaction${removed === 1 ? "" : "s"}${restored ? `; ${restored} from alert emails ${restored === 1 ? "is" : "are"} unconfirmed again` : ""}.`,
      );
      setResult(null);
      setReview(null);
    });
  }

  if (!data.accounts.length) {
    return <p className="rounded-xl border border-dashed border-hairline p-6 text-sm text-muted-foreground">Transactions are imported into an account, so <Link href="/accounts" className="text-foreground underline underline-offset-4">add one on Accounts</Link> first (a bank link, or one kept by hand).</p>;
  }

  if (result) {
    return (
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle2 className="size-5 text-inflow" />{" "}
            {result.imported === 0 && result.confirmed > 0
              ? `Confirmed ${result.confirmed.toLocaleString("en-US")} from alert emails`
              : `Imported ${result.imported.toLocaleString("en-US")} transaction${result.imported === 1 ? "" : "s"}`}
          </CardTitle>
          <CardDescription>
            {result.confirmed > 0 &&
              `${result.confirmed.toLocaleString("en-US")} recorded from alert emails ${result.confirmed === 1 ? "was" : "were"} confirmed. `}
            {result.skipped > 0 && `${result.skipped.toLocaleString("en-US")} row${result.skipped === 1 ? " was" : "s were"} skipped (duplicates, unreadable or left out). `}
            {result.transfers > 0 && `${result.transfers} transfer pair${result.transfers === 1 ? "" : "s"} detected. `}
            Rules and merchant memory categorized what they could; the rest waits in review.
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex-wrap gap-2">
          <Button asChild size="sm">
            <Link href="/transactions">View transactions</Link>
          </Button>
          <Button size="sm" variant="outline" onClick={() => (setResult(null), setReview(null), setFile(null))}>
            Import another file
          </Button>
          <Button size="sm" variant="ghost" onClick={undo} disabled={busy} className="ml-auto">
            {busy ? <Spinner /> : <Undo2 />} Undo this import
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (review) return <ReviewStep review={review} setReview={setReview} data={data} busy={busy} onBack={() => setReview(null)} onCommit={commit} saveProfile={saveProfile} profileName={profileName} />;

  if (plans) return <PlanImport files={plans} data={data} onExit={() => setPlans(null)} />;
  if (bulk) return <BulkImport files={bulk} data={data} onExit={() => setBulk(null)} />;

  if (!file) {
    return (
      <div className="grid gap-4">
        <FilePicker
          onLoad={load}
          onLoadMany={loadMany}
          hint="Export from your bank's website as CSV, or use its PDF statements — one file, or several at once (a year of monthly statements, or every account). Files are read in your browser, and nothing is saved until you confirm the import."
        />
        {profiles.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Saved mappings: {profiles.map((p) => p.name).join(", ")} — applied automatically when a file’s columns fit.
          </p>
        )}
      </div>
    );
  }

  const { unreadable: problems, zeros } = splitProblems(mapped?.problems ?? []);
  const reversed =
    !!mapped &&
    opts.amountMode === "single" &&
    !mapping.account &&
    !!data.accounts.find((a) => a.id === accountId)?.isLiability &&
    cardSignsLookReversed(mapped.rows);

  return (
    <div className="grid gap-6">
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <span className="truncate">{file.name}</span>
            <Badge variant="secondary" className="num font-normal">
              {(file.rows.length - (opts.hasHeader ? 1 : 0)).toLocaleString("en-US")} rows
            </Badge>
          </CardTitle>
          <CardDescription>Tell Wyvern Money which column is which.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          <MappingEditor
            file={file}
            opts={opts}
            mapping={mapping}
            profiles={profiles}
            onChange={(n) => (setOpts(n.opts), setMapping(n.mapping))}
            onApplyProfile={(p) => applySetup(profileSetup(p, file))}
            onDelimiter={setDelimiter}
          />
        </CardContent>
      </Card>

      <Card className="border-hairline">
        <CardHeader>
          <CardTitle>Where it goes</CardTitle>
          <CardDescription>
            {mapping.account ? "Match each account named in the file to one of yours." : "Every row goes into one account."} Only accounts you can edit are listed.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {mapping.account ? (
            <div className="grid gap-2">
              {accountValues.map((v) => (
                <div key={v} className="grid items-center gap-2 sm:grid-cols-[minmax(0,14rem)_1fr]">
                  <span className="truncate font-mono text-xs">{v || "(blank)"}</span>
                  <Select value={accountFor(v) || SKIP} onValueChange={(id) => setAccountMap((m) => ({ ...m, [v]: id }))}>
                    <SelectTrigger size="sm" className="w-full sm:w-72">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SKIP}>Skip these rows</SelectItem>
                      {data.accounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.name}
                          {a.visibility === "personal" && <span className="text-muted-foreground"> · personal</span>}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          ) : (
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger size="sm" className={cn("w-full sm:w-80", !accountId && "border-warning/60")} aria-label="Account to import into">
                <SelectValue placeholder="Choose an account" />
              </SelectTrigger>
              <SelectContent>
                {data.accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                    {a.visibility === "personal" && <span className="text-muted-foreground"> · personal</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {categoryValues.length > 0 && (
            <details className="group rounded-lg border border-hairline" open={categoryValues.length <= 12 || undefined}>
              <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-sm">
                <span>
                  Categories in the file <span className="num text-muted-foreground">({categoryValues.length})</span>
                </span>
                <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
              </summary>
              <div className="grid gap-2 border-t border-hairline p-3">
                <p className="text-xs text-muted-foreground">Matched by name where possible. Unmatched ones are left to your rules and merchant memory.</p>
                {categoryValues.map((v) => {
                  const id = categoryFor(v);
                  const name = id ? data.categoryOptions.find((o) => o.id === id)?.name : null;
                  return (
                    <div key={v} className="grid items-center gap-2 sm:grid-cols-[minmax(0,14rem)_1fr]">
                      <span className="truncate text-xs">{v}</span>
                      <CategoryPicker options={data.categoryOptions} value={id} onChange={(c) => setCategoryMap((m) => ({ ...m, [v]: c }))} noneLabel="Use rules & memory">
                        <Button variant="outline" size="sm" className="w-full justify-between font-normal sm:w-72">
                          <span className={cn("truncate", !name && "text-muted-foreground")}>{name ?? "Use rules & memory"}</span>
                          <ChevronDown className="opacity-50" />
                        </Button>
                      </CategoryPicker>
                    </div>
                  );
                })}
              </div>
            </details>
          )}
        </CardContent>
      </Card>

      {mapped && (
        <Card className="border-hairline">
          <CardHeader>
            <CardTitle>Preview</CardTitle>
            <CardDescription>
              <span className="num">{mapped.rows.length.toLocaleString("en-US")}</span> row{mapped.rows.length === 1 ? "" : "s"} read
              {zeros > 0 && (
                <>
                  , <span className="num">{zeros.toLocaleString("en-US")}</span> of a zero amount left out
                </>
              )}
              {problems.length > 0 && (
                <>
                  , <span className="num text-warning">{problems.length.toLocaleString("en-US")}</span> can’t be read and will be skipped
                </>
              )}
              {unassigned > 0 && (
                <>
                  , <span className="num">{unassigned.toLocaleString("en-US")}</span> have no account
                </>
              )}
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {reversed && <ReversedSignsNote onSwitch={() => setOpts((o) => ({ ...o, invertAmounts: !o.invertAmounts }))} />}
            <div className="@container overflow-hidden rounded-lg border border-hairline">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-24">Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="hidden @2xl:table-cell">Category</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mapped.rows.slice(0, 8).map((r) => (
                    <TableRow key={r.line}>
                      <TableCell className="num text-xs">{dayLabel(r.date, true)}</TableCell>
                      <TableCell className="max-w-0 truncate text-xs">{r.description}</TableCell>
                      <TableCell className="hidden max-w-40 truncate text-xs text-muted-foreground @2xl:table-cell">{r.category ?? "—"}</TableCell>
                      <TableCell className="text-right text-xs">
                        <Money cents={r.amountCents} tone="flow" currency={data.accounts.find((a) => a.id === accountId)?.currency} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {problems.length > 0 && (
              <details className="text-xs">
                <summary className="flex cursor-pointer items-center gap-1.5 text-warning">
                  <AlertTriangle className="size-3.5" /> Rows that can’t be read
                </summary>
                <ul className="mt-2 grid max-h-40 gap-0.5 overflow-y-auto text-muted-foreground">
                  {problems.slice(0, 200).map((p) => (
                    <li key={p.line}>
                      Line <span className="num">{p.line}</span>: {p.message}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </CardContent>
          <CardFooter className="flex-wrap items-center gap-3 border-t border-hairline pt-4">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={saveProfile} onCheckedChange={(v) => setSaveProfile(v === true)} /> Remember this mapping as
            </label>
            <Input value={profileName} onChange={(e) => setProfileName(e.target.value)} className="h-7 w-48" aria-label="Mapping name" maxLength={60} disabled={!saveProfile} />
            <div className="ml-auto flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => setFile(null)}>
                Choose another file
              </Button>
              <Button size="sm" onClick={check} disabled={busy || !importRows.length}>
                {busy && <Spinner />} Check for duplicates
              </Button>
            </div>
          </CardFooter>
        </Card>
      )}
    </div>
  );
}

function ReviewStep({
  review,
  setReview,
  data,
  busy,
  onBack,
  onCommit,
  saveProfile,
  profileName,
}: {
  review: Review;
  setReview: (r: Review) => void;
  data: ImportPageData;
  busy: boolean;
  onBack: () => void;
  onCommit: () => void;
  saveProfile: boolean;
  profileName: string;
}) {
  const dups = review.matches.filter(Boolean).length;
  const { rows: chosen, confirm } = chosenRows(review);
  const count = chosen.length;

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft /> Back to mapping
        </Button>
        <p className="text-sm text-muted-foreground">
          <span className="num text-foreground">{(review.matches.length - dups).toLocaleString("en-US")}</span> new ·{" "}
          <span className="num text-foreground">{dups.toLocaleString("en-US")}</span> look like transactions you already have
          {confirm.length > 0 && (
            <>
              {" "}
              (<span className="num text-foreground">{confirm.length.toLocaleString("en-US")}</span> recorded from alert emails, which the import confirms)
            </>
          )}
        </p>
      </div>
      <NotSavedYet />
      {review.coverage && <CoverageNote coverage={review.coverage} data={data} />}
      <ReviewLists review={review} setReview={setReview} data={data} />
      <div className="flex flex-wrap items-center justify-end gap-3">
        {saveProfile && profileName.trim() && <span className="text-xs text-muted-foreground">The mapping will be saved as “{profileName.trim()}”.</span>}
        <Button onClick={onCommit} disabled={busy || (count === 0 && confirm.length === 0)}>
          {busy && <Spinner />}{" "}
          {count === 0 && confirm.length > 0
            ? `Confirm ${confirm.length.toLocaleString("en-US")} from alert emails`
            : `Import ${count.toLocaleString("en-US")} transaction${count === 1 ? "" : "s"}${confirm.length ? `, confirm ${confirm.length.toLocaleString("en-US")}` : ""}`}
        </Button>
      </div>
    </div>
  );
}
