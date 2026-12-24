"use client";

import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, FileText, Files, Pencil, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  commitTransactionsImportAction,
  previewTransactionsImportAction,
  saveImportProfileAction,
  undoImportAction,
  type DuplicateMatch,
  type StatementBalances,
} from "@/lib/actions/imports";
import type { ImportAccountOption, ImportPageData, ImportProfileView } from "@/lib/data/imports";
import { callAction } from "@/lib/call-action";
import { addDays, dayLabel } from "@/lib/dates";
import type { ImportMapping } from "@/lib/db/schema/types";
import { accountLast4 } from "@/lib/finance/duplicates";
import { runInTurn, type OpenState } from "@/lib/import/bulk-run";
import {
  DATE_FORMAT_LABEL,
  cardSignsLookReversed,
  mapTransactions,
  MAX_IMPORT_ROWS,
  parseCsv,
  splitProblems,
  type Delimiter,
  type ImportTxRow,
  type ParsedTxRow,
  type RowProblem,
} from "@/lib/import/csv";
import { findCrossFileDuplicates } from "@/lib/import/overlap";
import type { ParsedStatement } from "@/lib/import/statement";
import { formatCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";
import { cn } from "@/lib/utils";
import { applyProfile, dateFormatsIn, DEFAULT_OPTIONS, detectSetup, formatKey, mappingReady, matchByName, type Options } from "./mapping";
import { MappingEditor, ReversedSignsNote } from "./mapping-editor";
import type { LoadedFile } from "./shared";
import { chosenRows, CoverageNote, NotSavedYet, ReviewLists, type Review } from "./review-lists";

/**
 * Several CSV files or PDF statements at once (a year of statements, or every account). CSV files
 * with the same columns share one mapping; PDF statements need none. Each file goes into its own
 * account. Before anything is written, every row is checked against what each account already
 * holds AND against the other files, so overlapping statement periods never import a transaction
 * twice. Each file becomes its own import (own Undo); "Undo all" reverses them together. When the server stops answering
 * halfway, the results say how far it came and "Import the rest" goes on from there.
 */

const SKIP = "__skip";
const PDF_GROUP = "__pdf";

interface Group {
  key: string;
  /** The PDF statements (no column mapping). */
  pdf: boolean;
  opts: Options;
  mapping: ImportMapping;
  profile: ImportProfileView | null;
  profileName: string;
  saveProfile: boolean;
  /** Account-column value -> account id (files with an Account column). */
  accountMap: Record<string, string>;
  editing: boolean;
}

interface Item {
  id: string;
  file: LoadedFile;
  group: string;
  accountId: string;
  skip: boolean;
  /** A PDF statement that doesn't add up: record its printed balances anyway (the person ticked it). */
  keepBalances?: boolean;
}

interface FileReview extends Review {
  id: string;
  /** The import's id, made here: sent again after a lost answer, the file is confirmed instead of imported twice. */
  importId: string;
  name: string;
  totalRows: number;
  error?: string;
}

interface FileResult {
  name: string;
  importId: string;
  /** Set once the import went through (or its answer was lost): not settled yet. */
  open?: OpenState;
  batchId: string | null;
  imported: number;
  /** Transactions from bank alert emails this file confirmed. */
  confirmed?: number;
  skipped: number;
  transfers: number;
  /** Statement balances recorded. */
  balances?: number;
  note?: string;
  undone?: boolean;
}

const NOT_CHECKED = "No answer from the server, so the files weren't all checked. Nothing was saved: press Check again when you're back online.";
const UNSURE = "No answer from the server: it may or may not be imported.";
const OUTDATED = "Not imported by this page: the app was updated meanwhile.";

/** A file that added nothing (yet), and why. */
const nothingFrom = (r: FileReview, note: string, open?: OpenState): FileResult => ({
  name: r.name,
  importId: r.importId,
  open,
  batchId: null,
  imported: 0,
  skipped: r.totalRows,
  transfers: 0,
  note,
});

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Best guess of a file's account: the account's last digits in the file name, then the account's name, then the saved mapping's account. */
function guessAccount(fileName: string, accounts: ImportAccountOption[], profile: ImportProfileView | null): string {
  if (accounts.length === 1) return accounts[0].id;
  const name = norm(fileName.replace(/\.[^.]+$/, ""));
  const byDigits = accounts.filter((a) => {
    const digits = accountLast4(a.mask, a.name);
    return digits && new RegExp(`(^|\\D)${digits}(\\D|$)`).test(fileName);
  });
  if (byDigits.length === 1) return byDigits[0].id;
  const byName = accounts.filter((a) => {
    const words = norm(a.name)
      .split(" ")
      .filter((w) => w.length >= 3);
    return words.length > 0 && words.every((w) => name.includes(w));
  });
  if (byName.length === 1) return byName[0].id;
  if (profile?.accountId && accounts.some((a) => a.id === profile.accountId)) return profile.accountId;
  return "";
}

function initialState(files: LoadedFile[], data: ImportPageData) {
  const profiles = data.profiles.filter((p) => p.kind === "transactions");
  const groups: Group[] = [];
  const items: Item[] = [];
  files.forEach((f, i) => {
    if (f.statement) {
      if (!groups.some((g) => g.pdf)) {
        groups.push({
          key: PDF_GROUP,
          pdf: true,
          opts: DEFAULT_OPTIONS,
          mapping: { date: "", description: "" },
          profile: null,
          profileName: "",
          saveProfile: false,
          accountMap: {},
          editing: false,
        });
      }
      const hint = f.statement.last4 ? `${f.name} ${f.statement.last4}` : f.name;
      items.push({ id: String(i), file: f, group: PDF_GROUP, accountId: guessAccount(hint, data.accounts, null), skip: false });
      return;
    }
    const key = formatKey(f);
    let g = groups.find((x) => x.key === key);
    if (!g) {
      const s = detectSetup(f, profiles, undefined, files.filter((x) => !x.statement && formatKey(x) === key));
      g = {
        key,
        pdf: false,
        opts: s.opts,
        mapping: s.mapping,
        profile: s.profile,
        profileName: s.profileName,
        saveProfile: false,
        accountMap: {},
        editing: !mappingReady(s.mapping, s.opts),
      };
      groups.push(g);
    }
    const file = g.opts.delimiter !== f.delimiter ? { ...f, rows: parseCsv(f.text, g.opts.delimiter).rows, delimiter: g.opts.delimiter } : f;
    items.push({ id: String(i), file, group: key, accountId: guessAccount(f.name, data.accounts, g.profile), skip: false });
  });
  return { groups, items };
}

function range(rows: { date: string }[]): [string, string] | null {
  if (!rows.length) return null;
  let from = rows[0].date;
  let to = rows[0].date;
  for (const r of rows) {
    if (r.date < from) from = r.date;
    if (r.date > to) to = r.date;
  }
  return [from, to];
}

const rangeLabel = (r: [string, string] | null) => (r ? (r[0] === r[1] ? dayLabel(r[0], true) : `${dayLabel(r[0], true)} – ${dayLabel(r[1], true)}`) : "—");

export function BulkImport({ files, data, onExit }: { files: LoadedFile[]; data: ImportPageData; onExit: () => void }) {
  const profiles = data.profiles.filter((p) => p.kind === "transactions");
  const [{ groups, items }, setState] = useState(() => initialState(files, data));
  const [reviews, setReviews] = useState<FileReview[] | null>(null);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [results, setResults] = useState<FileResult[] | null>(null);

  const setGroup = (key: string, patch: Partial<Group>) => setState((s) => ({ ...s, groups: s.groups.map((g) => (g.key === key ? { ...g, ...patch } : g)) }));
  const setItem = (id: string, patch: Partial<Item>) => setState((s) => ({ ...s, items: s.items.map((it) => (it.id === id ? { ...it, ...patch } : it)) }));

  /** Choosing a statement's account also fills in the other statements of the same card or account that have none yet. */
  function setStatementAccount(id: string, accountId: string) {
    setState((s) => {
      const st = s.items.find((it) => it.id === id)?.file.statement;
      const same = (o: ParsedStatement | undefined) => !!st?.last4 && o?.last4 === st.last4 && o.kind === st.kind;
      return { ...s, items: s.items.map((it) => (it.id === id || (!it.accountId && same(it.file.statement)) ? { ...it, accountId } : it)) };
    });
  }

  function setDelimiter(key: string, d: Delimiter) {
    setState((s) => ({
      groups: s.groups.map((g) => (g.key === key ? { ...g, opts: { ...g.opts, delimiter: d } } : g)),
      items: s.items.map((it) => (it.group === key ? { ...it, file: { ...it.file, rows: parseCsv(it.file.text, d).rows, delimiter: d } } : it)),
    }));
  }

  function applyGroupProfile(key: string, p: ImportProfileView) {
    setState((s) => {
      const first = s.items.find((it) => it.group === key)!;
      const setup = applyProfile(p, first.file);
      return {
        groups: s.groups.map((g) => (g.key === key ? { ...g, opts: setup.opts, mapping: setup.mapping, profile: p, profileName: p.name } : g)),
        items: s.items.map((it) =>
          it.group === key
            ? {
                ...it,
                file: { ...it.file, rows: p.delimiter !== it.file.delimiter ? parseCsv(it.file.text, p.delimiter).rows : it.file.rows, delimiter: p.delimiter },
                accountId: it.accountId || guessAccount(it.file.name, data.accounts, p),
              }
            : it,
        ),
      };
    });
  }

  /** Every file, read with its group's mapping. */
  const mapped = useMemo(() => {
    const out = new Map<string, { rows: ParsedTxRow[]; problems: RowProblem[] }>();
    for (const it of items) {
      const st = it.file.statement;
      if (st) {
        out.set(it.id, { rows: st.rows.map((r) => ({ ...r, category: null, account: null, notes: null })), problems: [] });
        continue;
      }
      const g = groups.find((x) => x.key === it.group)!;
      if (mappingReady(g.mapping, g.opts)) out.set(it.id, mapTransactions(it.file.rows, g.mapping, g.opts));
    }
    return out;
  }, [items, groups]);

  function accountFor(g: Group, value: string) {
    return g.accountMap[value] ?? matchByName(data.accounts, value) ?? "";
  }

  function rowsFor(it: Item): ImportTxRow[] {
    const g = groups.find((x) => x.key === it.group)!;
    const m = mapped.get(it.id);
    if (!m || it.skip) return [];
    const out: ImportTxRow[] = [];
    for (const r of m.rows) {
      const acc = g.mapping.account ? accountFor(g, r.account ?? "") : it.accountId;
      if (!acc || acc === SKIP) continue;
      out.push({
        accountId: acc,
        date: r.date,
        description: r.description,
        amountCents: r.amountCents,
        categoryId: g.mapping.category && r.category ? (matchByName(data.categoryOptions, r.category) ?? null) : null,
        categoryText: r.category?.slice(0, 120) ?? null,
        notes: r.notes,
      });
    }
    return out;
  }

  const active = items.filter((it) => !it.skip);
  /** A PDF statement's closing date: two statements closing a month apart never share a row. */
  const closingOf = (id: string) => items.find((it) => it.id === id)?.file.statement?.periodEnd ?? null;
  const totalRows = active.reduce((n, it) => n + (mapped.get(it.id)?.rows.length ?? 0), 0);
  const notReady = groups.filter((g) => !g.pdf && !mappingReady(g.mapping, g.opts) && active.some((it) => it.group === g.key));
  const csvGroups = groups.filter((g) => !g.pdf);

  /** A statement's printed balances to record with its import: when it adds up, or when the person chose to anyway. */
  function statementBalances(id: string): StatementBalances | null {
    const it = items.find((x) => x.id === id);
    const st = it?.file.statement;
    if (!it?.accountId || !st?.periodEnd || st.closingCents === null) return null;
    if (!st.reconciled && !it.keepBalances) return null;
    return {
      accountId: it.accountId,
      opening: st.periodStart && st.openingCents !== null ? { date: addDays(st.periodStart, -1), balanceCents: st.openingCents } : null,
      closing: { date: st.periodEnd, balanceCents: st.closingCents },
    };
  }
  const noAccount = active.filter((it) => {
    const g = groups.find((x) => x.key === it.group)!;
    return !g.mapping.account && !it.accountId;
  });

  async function check() {
    if (notReady.length) return void toast.error("Finish the column mapping first.");
    if (noAccount.length) return void toast.error(`Choose an account for ${noAccount.length === 1 ? noAccount[0].file.name : `${noAccount.length} files`}.`);
    const prepared = active
      .map((it) => ({ it, rows: rowsFor(it), total: (mapped.get(it.id)?.rows.length ?? 0) + (mapped.get(it.id)?.problems.length ?? 0) }))
      .filter((p) => p.rows.length > 0)
      .sort((a, b) => (range(a.rows)![0] + a.it.file.name).localeCompare(range(b.rows)![0] + b.it.file.name));
    if (!prepared.length) return void toast.error("None of the files has rows to import.");
    const out: FileReview[] = [];
    try {
      for (const [n, p] of prepared.entries()) {
        setProgress({ label: `Checking ${p.it.file.name}`, done: n, total: prepared.length });
        const base = { id: p.it.id, importId: randomId(), name: p.it.file.name, rows: p.rows, totalRows: p.total, forced: new Set<number>(), dropped: new Set<number>() };
        if (p.rows.length > MAX_IMPORT_ROWS) {
          out.push({ ...base, matches: p.rows.map(() => null), error: `Over ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows — split this file.` });
          continue;
        }
        const res = await callAction(() => previewTransactionsImportAction({ rows: p.rows, statementCloses: closingOf(p.it.id) }), NOT_CHECKED);
        // Back to the files as they were set up: a check writes nothing, so it's simply done again.
        if (!res.ok && res.lost) return void toast.error(res.error, { duration: 10_000 });
        if (!res.ok) out.push({ ...base, matches: p.rows.map(() => null), error: res.error });
        else out.push({ ...base, matches: res.data.matches, known: res.data.known, coverage: res.data.coverage });
      }
    } finally {
      setProgress(null);
    }
    // Rows repeated across files (overlapping statement periods), against earlier files in date order.
    const usable = out.filter((r) => !r.error);
    const cross = findCrossFileDuplicates(
      usable.map((r) => r.rows),
      { closings: usable.map((r) => closingOf(r.id)) },
    );
    usable.forEach((r, k) => {
      r.matches = r.matches.map((m, i): DuplicateMatch | null => {
        if (m) return m;
        const c = cross[k][i];
        if (!c) return null;
        const twin = usable[c.file].rows[c.row];
        return { date: twin.date, payee: twin.description, imported: false, file: usable[c.file].name };
      });
    });
    setReviews(out);
  }

  async function saveProfiles() {
    for (const g of groups) {
      if (g.pdf || !g.saveProfile || !g.profileName.trim() || !active.some((it) => it.group === g.key)) continue;
      const accs = new Set(items.filter((it) => it.group === g.key && !it.skip).map((it) => it.accountId));
      const saved = await callAction(
        () =>
          saveImportProfileAction({
            name: g.profileName.trim(),
            kind: "transactions",
            accountId: !g.mapping.account && accs.size === 1 ? [...accs][0] || null : null,
            mapping: Object.fromEntries(Object.entries(g.mapping).filter(([, v]) => v)) as ImportMapping,
            dateFormat: g.opts.dateFormat,
            amountMode: g.opts.amountMode,
            invertAmounts: g.opts.invertAmounts,
            hasHeader: g.opts.hasHeader,
            delimiter: g.opts.delimiter,
            decimalComma: g.opts.decimalComma,
          }),
        "No answer from the server.",
      );
      if (!saved.ok) toast.error(`Couldn't save the mapping “${g.profileName.trim()}”: ${saved.error}`);
    }
  }

  /** Import one file; an answer that never comes leaves it open, and the run stops there. */
  async function commitFile(r: FileReview, settled: FileResult[]): Promise<FileResult> {
    const { rows: chosen, confirm } = chosenRows(r);
    const statement = statementBalances(r.id);
    if (!chosen.length && !confirm.length && !statement) return nothingFrom(r, "Nothing new in this file.");
    const res = await callAction(
      () =>
        commitTransactionsImportAction({
          importId: r.importId,
          rows: chosen,
          confirm,
          known: r.known,
          earlierBatches: settled.map((d) => d.batchId).filter((id): id is string => !!id),
          fileName: r.name,
          totalRows: r.totalRows,
          statement,
          statementCloses: closingOf(r.id),
        }),
      UNSURE,
    );
    if (res.ok) return { name: r.name, importId: r.importId, ...res.data };
    if (res.lost === "updated") return nothingFrom(r, OUTDATED, "outdated");
    return nothingFrom(r, res.error, res.lost && "unsure");
  }

  /** Import the files, or (after the server stopped answering) the ones that are left. */
  async function commit() {
    if (!reviews) return;
    const todo = reviews.filter((r) => !r.error);
    try {
      setProgress({ label: "Importing", done: 0, total: todo.length });
      if (!results) await saveProfiles();
      const out = await runInTurn(
        todo,
        results,
        (r) => nothingFrom(r, "Not imported yet.", "waiting"),
        (r, n, settled) => {
          setProgress({ label: `Importing ${r.name}`, done: n, total: todo.length });
          return commitFile(r, settled);
        },
      );
      setResults(out);
    } finally {
      setProgress(null);
    }
  }

  async function undoAll() {
    if (!results) return;
    let removed = 0;
    let restored = 0;
    let undone = 0;
    let lost = false;
    const next = [...results];
    // A file whose answer was lost may have been imported: it's undone if it was.
    const undoable = next
      .map((r, i) => [r, i] as const)
      .filter(([r]) => (r.batchId || r.open === "unsure") && !r.undone)
      .reverse();
    try {
      for (const [n, [r, i]] of undoable.entries()) {
        setProgress({ label: `Undoing ${r.name}`, done: n, total: undoable.length });
        const res = await callAction(
          () => undoImportAction({ id: r.importId, ifThere: true }),
          "no answer from the server, so it may or may not be undone. Press Undo all again when you're back online.",
        );
        if (!res.ok) {
          toast.error(`${r.name}: ${res.error}`, { duration: 10_000 });
          lost = !!res.lost;
          if (lost) break;
          continue;
        }
        removed += res.data.removed;
        restored += res.data.restored;
        undone++;
        next[i] = { ...r, open: undefined, note: "Not imported.", undone: true };
      }
    } finally {
      setProgress(null);
    }
    setResults(next);
    // Not over the message that the undo stopped halfway.
    if (undone && !lost) {
      toast.success(
        `Undone — removed ${removed.toLocaleString("en-US")} transaction${removed === 1 ? "" : "s"}${restored ? `; ${restored} from alert emails ${restored === 1 ? "is" : "are"} unconfirmed again` : ""}.`,
      );
    }
  }

  if (progress) {
    return (
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Spinner /> {progress.label}
          </CardTitle>
          <CardDescription>
            File <span className="num">{progress.done + 1}</span> of <span className="num">{progress.total}</span> — keep this page open.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Progress value={(progress.done / progress.total) * 100} />
        </CardContent>
      </Card>
    );
  }

  if (results) return <Results results={results} onUndo={undoAll} onContinue={commit} onExit={onExit} />;
  if (reviews) {
    const statements = reviews.filter((r) => !r.error && statementBalances(r.id)).length;
    return <BulkReview reviews={reviews} setReviews={setReviews} data={data} statements={statements} onBack={() => setReviews(null)} onCommit={commit} />;
  }

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onExit}>
          <ArrowLeft /> Choose different files
        </Button>
        <p className="text-sm text-muted-foreground">
          <span className="num text-foreground">{active.length}</span> file
          {active.length === 1 ? "" : "s"} · <span className="num text-foreground">{totalRows.toLocaleString("en-US")}</span> rows
          {csvGroups.length > 1 && (
            <>
              {" "}
              · <span className="num text-foreground">{csvGroups.length}</span> different formats
            </>
          )}
        </p>
      </div>

      {groups.map((g) =>
        g.pdf ? (
          <StatementCard key={g.key} items={items.filter((it) => it.group === g.key)} data={data} setItem={setItem} onAccount={setStatementAccount} />
        ) : (
          <GroupCard
            key={g.key}
            index={csvGroups.length > 1 ? csvGroups.indexOf(g) + 1 : null}
            group={g}
            items={items.filter((it) => it.group === g.key)}
            mapped={mapped}
            data={data}
            profiles={profiles}
            setGroup={(patch) => setGroup(g.key, patch)}
            setItem={setItem}
            onDelimiter={(d) => setDelimiter(g.key, d)}
            onProfile={(p) => applyGroupProfile(g.key, p)}
            accountFor={(v) => accountFor(g, v)}
          />
        ),
      )}

      <div className="flex flex-wrap items-center justify-end gap-3">
        {noAccount.length > 0 && <span className="text-xs text-warning">Choose an account for every file.</span>}
        <Button onClick={check} disabled={!active.length || notReady.length > 0 || noAccount.length > 0}>
          <Files /> Check {active.length} file{active.length === 1 ? "" : "s"} for duplicates
        </Button>
      </div>
    </div>
  );
}

const periodLabel = (st: ParsedStatement) =>
  st.periodStart && st.periodEnd
    ? `${dayLabel(st.periodStart, true)} – ${dayLabel(st.periodEnd, true)}`
    : st.periodEnd
      ? `to ${dayLabel(st.periodEnd, true)}`
      : null;

function StatementCard({
  items,
  data,
  setItem,
  onAccount,
}: {
  items: Item[];
  data: ImportPageData;
  setItem: (id: string, patch: Partial<Item>) => void;
  onAccount: (id: string, accountId: string) => void;
}) {
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          PDF statements
          <Badge variant="secondary" className="num font-normal">
            {items.length} file{items.length === 1 ? "" : "s"}
          </Badge>
        </CardTitle>
        <CardDescription>
          Read from each statement’s text. When the opening balance plus the transactions comes to the closing balance, the statement was read correctly, and
          its two balances are recorded as well so the balance history reaches back to it. When it doesn’t, you can still choose to record them. An account you
          keep by hand takes its balance from the newest statement, unless you typed one for that day or a later one.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-hairline rounded-lg border border-hairline">
          {items.map((it) => {
            const st = it.file.statement!;
            const account = data.accounts.find((a) => a.id === it.accountId);
            const money = (cents: number) => formatCents(cents, { currency: account?.currency });
            const mismatch = account && (st.kind === "card") !== account.isLiability;
            const period = periodLabel(st);
            return (
              <li key={it.id} className={cn("grid gap-2 px-3 py-2.5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center", it.skip && "opacity-50")}>
                <div className="grid min-w-0 gap-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate text-sm font-medium">{it.file.name}</span>
                  </div>
                  <div className="pl-6 text-xs text-muted-foreground">
                    <span className="num">{st.rows.length.toLocaleString("en-US")}</span> row{st.rows.length === 1 ? "" : "s"}
                    {period && <> · {period}</>} · {st.kind === "card" ? "card" : "bank"} statement
                    {st.last4 && (
                      <>
                        {" "}
                        ending <span className="num">{st.last4}</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-start gap-1.5 pl-6 text-xs">
                    {st.reconciled ? (
                      <span className="text-inflow">
                        <CheckCircle2 className="mr-1 inline size-3.5 align-[-3px]" aria-hidden />
                        Adds up: <span className="num">{money(st.openingCents!)}</span> to <span className="num">{money(st.closingCents!)}</span>
                      </span>
                    ) : st.differenceCents !== null ? (
                      <span className="text-warning">
                        <AlertTriangle className="mr-1 inline size-3.5 align-[-3px]" aria-hidden />
                        Off by <span className="num">{money(Math.abs(st.differenceCents))}</span>, so some rows may be missing or misread. Rows can still
                        be imported.
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No opening and closing balance found, so it can’t be checked. Rows can still be imported.</span>
                    )}
                  </div>
                  {!st.reconciled && st.differenceCents !== null && st.periodEnd && st.closingCents !== null && (
                    <label className="flex items-start gap-2 pl-6 text-xs">
                      <Checkbox
                        className="mt-px"
                        checked={!!it.keepBalances}
                        onCheckedChange={(v) => setItem(it.id, { keepBalances: v === true })}
                        disabled={it.skip}
                      />
                      <span>
                        Record its printed balances anyway:{" "}
                        {st.periodStart && st.openingCents !== null && (
                          <>
                            <span className="num">{money(st.openingCents)}</span> on {dayLabel(addDays(st.periodStart, -1), true)} and{" "}
                          </>
                        )}
                        <span className="num">{money(st.closingCents)}</span> on {dayLabel(st.periodEnd, true)}. Check them against the statement first.
                      </span>
                    </label>
                  )}
                  {st.warnings.map((w) => (
                    <div key={w} className="pl-6 text-xs text-warning">
                      {w}
                    </div>
                  ))}
                  {mismatch && (
                    <div className="pl-6 text-xs text-warning">
                      This is a {st.kind === "card" ? "card" : "bank"} statement, but {account.name} is{" "}
                      {account.isLiability ? "a credit card or loan" : "not a credit card"}.
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Select value={it.accountId} onValueChange={(v) => onAccount(it.id, v)} disabled={it.skip}>
                    <SelectTrigger
                      size="sm"
                      className={cn("w-full md:w-64", !it.accountId && !it.skip && "border-warning/60")}
                      aria-label={`Account for ${it.file.name}`}
                    >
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
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setItem(it.id, { skip: !it.skip })}
                    aria-label={it.skip ? `Include ${it.file.name}` : `Leave out ${it.file.name}`}
                    title={it.skip ? "Include this file" : "Leave this file out"}
                  >
                    {it.skip ? <Undo2 /> : <X />}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function GroupCard({
  index,
  group: g,
  items,
  mapped,
  data,
  profiles,
  setGroup,
  setItem,
  onDelimiter,
  onProfile,
  accountFor,
}: {
  index: number | null;
  group: Group;
  items: Item[];
  mapped: Map<string, { rows: ParsedTxRow[]; problems: RowProblem[] }>;
  data: ImportPageData;
  profiles: ImportProfileView[];
  setGroup: (patch: Partial<Group>) => void;
  setItem: (id: string, patch: Partial<Item>) => void;
  onDelimiter: (d: Delimiter) => void;
  onProfile: (p: ImportProfileView) => void;
  accountFor: (value: string) => string;
}) {
  const ready = mappingReady(g.mapping, g.opts);
  const sample = items[0].file;
  const alike = useMemo(() => items.map((it) => it.file), [items]);
  const unsureDates = ready && !g.profile && dateFormatsIn(alike, g.mapping.date, g.opts.hasHeader).length > 1;
  const accountValues = g.mapping.account
    ? [...new Set(items.filter((it) => !it.skip).flatMap((it) => mapped.get(it.id)?.rows.map((r) => r.account ?? "") ?? []))].sort()
    : [];
  // Rows headed for a card or loan (one amount column): do their signs fit one?
  const liabilityRows =
    ready && g.opts.amountMode === "single" && !g.mapping.account
      ? items
          .filter((it) => !it.skip && data.accounts.find((a) => a.id === it.accountId)?.isLiability)
          .flatMap((it) => mapped.get(it.id)?.rows ?? [])
      : [];
  const reversed = cardSignsLookReversed(liabilityRows);
  const summary = [
    `Date: ${g.mapping.date}, ${DATE_FORMAT_LABEL[g.opts.dateFormat]}`,
    `Description: ${g.mapping.description}`,
    g.opts.amountMode === "single"
      ? `Amount: ${g.mapping.amount} (${g.opts.invertAmounts ? "positive = money out" : "positive = money in"})`
      : `Debit: ${g.mapping.debit} · Credit: ${g.mapping.credit}`,
    g.mapping.category && `Category: ${g.mapping.category}`,
    g.mapping.account && `Account: ${g.mapping.account}`,
  ].filter(Boolean);

  return (
    <Card className="border-hairline">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1.5">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {index ? `Format ${index}` : "Columns"}
            <Badge variant="secondary" className="num font-normal">
              {items.length} file{items.length === 1 ? "" : "s"}
            </Badge>
          </CardTitle>
          <CardDescription>
            {g.profile ? (
              <>Using your saved mapping “{g.profile.name}”.</>
            ) : ready ? (
              g.opts.hasHeader ? (
                "Columns guessed from the header row — check them."
              ) : (
                "These files have no column names — check that each column is right."
              )
            ) : (
              "Tell Wyvern Money which column is which."
            )}
          </CardDescription>
        </div>
        {ready && (
          <Button size="sm" variant="outline" onClick={() => setGroup({ editing: !g.editing })}>
            {g.editing ? <ChevronDown className="rotate-180" /> : <Pencil />} {g.editing ? "Hide columns" : "Edit columns"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid gap-5">
        {g.editing || !ready ? (
          <MappingEditor
            file={sample}
            alike={alike}
            opts={g.opts}
            mapping={g.mapping}
            profiles={profiles}
            onChange={(n) => setGroup({ opts: n.opts, mapping: n.mapping, profile: null })}
            onApplyProfile={onProfile}
            onDelimiter={onDelimiter}
          />
        ) : (
          <div className="grid gap-1 text-xs">
            <p className="text-muted-foreground">{summary.join(" · ")}</p>
            {unsureDates && <p className="text-warning">These dates fit more than one format. Check that each file covers the right days below, or pick the format under Edit columns.</p>}
          </div>
        )}

        {accountValues.length > 0 && (
          <div className="grid gap-2">
            <p className="text-xs text-muted-foreground">Match each account named in these files to one of yours.</p>
            {accountValues.map((v) => (
              <div key={v} className="grid items-center gap-2 sm:grid-cols-[minmax(0,14rem)_1fr]">
                <span className="truncate font-mono text-xs">{v || "(blank)"}</span>
                <Select value={accountFor(v) || SKIP} onValueChange={(id) => setGroup({ accountMap: { ...g.accountMap, [v]: id } })}>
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
        )}

        <ul className="divide-y divide-hairline rounded-lg border border-hairline">
          {items.map((it) => {
            const m = mapped.get(it.id);
            const { unreadable, zeros } = splitProblems(m?.problems ?? []);
            return (
              <li key={it.id} className={cn("grid gap-2 px-3 py-2.5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center", it.skip && "opacity-50")}>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{it.file.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {m ? (
                      <>
                        <span className="num">{m.rows.length.toLocaleString("en-US")}</span> row{m.rows.length === 1 ? "" : "s"} · {rangeLabel(range(m.rows))}
                        {zeros > 0 && (
                          <>
                            {" "}
                            · <span className="num">{zeros}</span> of a zero amount left out
                          </>
                        )}
                        {unreadable.length > 0 && (
                          <span className="text-warning">
                            {" "}
                            · <span className="num">{unreadable.length}</span> can’t be read (line <span className="num">{unreadable[0].line}</span>:{" "}
                            {unreadable[0].message})
                          </span>
                        )}
                      </>
                    ) : (
                      "Waiting for the column mapping"
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {g.mapping.account ? (
                    <span className="text-xs text-muted-foreground">Accounts from the Account column</span>
                  ) : (
                    <Select value={it.accountId} onValueChange={(v) => setItem(it.id, { accountId: v })} disabled={it.skip}>
                      <SelectTrigger
                        size="sm"
                        className={cn("w-full md:w-64", !it.accountId && !it.skip && "border-warning/60")}
                        aria-label={`Account for ${it.file.name}`}
                      >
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
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setItem(it.id, { skip: !it.skip })}
                    aria-label={it.skip ? `Include ${it.file.name}` : `Leave out ${it.file.name}`}
                    title={it.skip ? "Include this file" : "Leave this file out"}
                  >
                    {it.skip ? <Undo2 /> : <X />}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        {reversed && <ReversedSignsNote onSwitch={() => setGroup({ opts: { ...g.opts, invertAmounts: !g.opts.invertAmounts }, profile: null })} />}
        {g.mapping.category && (
          <p className="text-xs text-muted-foreground">
            Categories in the files are matched to yours by name; the rest is left to your rules and merchant memory.
          </p>
        )}
      </CardContent>
      {ready && !g.profile && (
        <CardFooter className="flex-wrap items-center gap-3 border-t border-hairline pt-4">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={g.saveProfile} onCheckedChange={(v) => setGroup({ saveProfile: v === true })} /> Remember this mapping as
          </label>
          <Input
            value={g.profileName}
            onChange={(e) => setGroup({ profileName: e.target.value })}
            className="h-7 w-48"
            aria-label="Mapping name"
            maxLength={60}
            disabled={!g.saveProfile}
          />
        </CardFooter>
      )}
    </Card>
  );
}

function BulkReview({
  reviews,
  setReviews,
  data,
  statements,
  onBack,
  onCommit,
}: {
  reviews: FileReview[];
  setReviews: (r: FileReview[]) => void;
  data: ImportPageData;
  /** PDF statements that added up: their balances are recorded too. */
  statements: number;
  onBack: () => void;
  onCommit: () => void;
}) {
  const accountName = (id: string) => data.accounts.find((a) => a.id === id)?.name ?? "";
  const stats = reviews.map((r) => {
    const existing = r.matches.filter((m) => m && !m.file).length;
    const overlap = r.matches.filter((m) => m?.file).length;
    const fresh = r.matches.length - existing - overlap;
    const picked = chosenRows(r);
    const chosen = r.error ? 0 : picked.rows.length;
    const alerts = r.error ? 0 : picked.confirm.length;
    return { existing, overlap, fresh, chosen, alerts };
  });
  const total = stats.reduce((n, s) => n + s.chosen, 0);
  const alerts = stats.reduce((n, s) => n + s.alerts, 0);
  const files = reviews.filter((r, i) => !r.error && stats[i].chosen + stats[i].alerts > 0).length;
  const sum = (k: "existing" | "overlap" | "fresh") => stats.reduce((n, s) => n + s[k], 0);
  // Above the list as well as below it: with many files the one below is off the screen.
  const importButton = (
    <Button onClick={onCommit} disabled={total === 0 && statements === 0 && alerts === 0}>
      {total === 0
        ? alerts > 0
          ? `Confirm ${alerts.toLocaleString("en-US")} from alert emails`
          : `Record the balances of ${statements} statement${statements === 1 ? "" : "s"}`
        : `Import ${total.toLocaleString("en-US")} transaction${total === 1 ? "" : "s"} from ${files} file${files === 1 ? "" : "s"}`}
    </Button>
  );

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft /> Back to files
        </Button>
        <p className="text-sm text-muted-foreground">
          <span className="num text-foreground">{sum("fresh").toLocaleString("en-US")}</span> new ·{" "}
          <span className="num text-foreground">{sum("existing").toLocaleString("en-US")}</span> already here ·{" "}
          <span className="num text-foreground">{sum("overlap").toLocaleString("en-US")}</span> repeated in another file
        </p>
      </div>

      <NotSavedYet>{reviews.length > 1 && importButton}</NotSavedYet>

      <div className="grid gap-3">
        {reviews.map((r, i) => {
          const s = stats[i];
          const accounts = [...new Set(r.rows.map((x) => x.accountId))];
          return (
            <details key={r.id} className="group rounded-xl border border-hairline" open={reviews.length === 1 || undefined}>
              <summary className="grid cursor-pointer list-none gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                    <span className="truncate text-sm font-medium">{r.name}</span>
                  </div>
                  <div className="truncate pl-6 text-xs text-muted-foreground">
                    {accounts.length === 1 ? accountName(accounts[0]) : `${accounts.length} accounts`} · {rangeLabel(range(r.rows))}
                  </div>
                </div>
                {r.error ? (
                  <span className="flex items-center gap-1.5 pl-6 text-xs text-warning sm:pl-0">
                    <AlertTriangle className="size-3.5" /> {r.error}
                  </span>
                ) : (
                  <div className="flex flex-wrap gap-1.5 pl-6 sm:pl-0">
                    <Badge variant="secondary" className="num font-normal">
                      {s.fresh.toLocaleString("en-US")} new
                    </Badge>
                    {s.existing > 0 && (
                      <Badge variant="outline" className="num font-normal">
                        {s.existing.toLocaleString("en-US")} already here
                      </Badge>
                    )}
                    {s.alerts > 0 && (
                      <Badge variant="outline" className="num font-normal">
                        {s.alerts.toLocaleString("en-US")} to confirm
                      </Badge>
                    )}
                    {s.overlap > 0 && (
                      <Badge variant="outline" className="num font-normal text-warning">
                        {s.overlap.toLocaleString("en-US")} in another file
                      </Badge>
                    )}
                  </div>
                )}
              </summary>
              {!r.error && (
                <div className="grid gap-4 border-t border-hairline p-4">
                  {r.coverage && <CoverageNote coverage={r.coverage} data={data} compact />}
                  <ReviewLists review={r} setReview={(next) => setReviews(reviews.map((x) => (x.id === r.id ? { ...x, ...next } : x)))} data={data} />
                </div>
              )}
            </details>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-xs text-muted-foreground">
          Each file becomes its own import, so it can be undone on its own.
          {statements > 0 && ` The balances of ${statements} statement${statements === 1 ? "" : "s"} are recorded too.`}
          {alerts > 0 && ` ${alerts.toLocaleString("en-US")} recorded from alert emails ${alerts === 1 ? "is" : "are"} confirmed.`}
        </span>
        {importButton}
      </div>
    </div>
  );
}

function Results({
  results,
  onUndo,
  onContinue,
  onExit,
}: {
  results: FileResult[];
  onUndo: () => void;
  /** Go on with the files that are left after the server stopped answering. */
  onContinue: () => void;
  onExit: () => void;
}) {
  const live = results.filter((r) => r.batchId && !r.undone);
  const imported = live.reduce((n, r) => n + r.imported, 0);
  const transfers = live.reduce((n, r) => n + r.transfers, 0);
  const balances = live.reduce((n, r) => n + (r.balances ?? 0), 0);
  const confirmed = live.reduce((n, r) => n + (r.confirmed ?? 0), 0);
  const unsure = results.filter((r) => r.open === "unsure").length;
  const left = results.filter((r) => r.open).length;
  const undone = results.some((r) => r.undone);
  const allUndone = undone && live.length === 0 && !unsure;
  const nothing = !results.some((r) => r.batchId);
  // Once some are undone, going on would leave out what this check found repeated in them: check the files again instead.
  const stopped = left > 0 && !undone;
  const outdated = results.some((r) => r.open === "outdated");
  const undoable = live.length + unsure;
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {allUndone ? (
            <>
              <Undo2 className="size-5" /> Import undone
            </>
          ) : stopped ? (
            <>
              <AlertTriangle className="size-5 text-warning" /> Stopped: {results.length - left} of {results.length} files done
            </>
          ) : nothing ? (
            <>
              <AlertTriangle className="size-5 text-warning" /> Nothing was imported
            </>
          ) : (
            <>
              <CheckCircle2 className="size-5 text-inflow" /> Imported {imported.toLocaleString("en-US")} transaction{imported === 1 ? "" : "s"} from {live.length}{" "}
              file
              {live.length === 1 ? "" : "s"}
            </>
          )}
        </CardTitle>
        <CardDescription>
          {allUndone ? (
            "Every transaction and balance these files added was removed."
          ) : stopped ? (
            outdated ? (
              "The app was updated while this page was open. What was imported is saved. Reload the page and choose the files again: what's already here is recognized."
            ) : (
              "The server stopped answering. What was imported is saved. When you're back online, import the rest: no file is imported twice."
            )
          ) : nothing ? (
            "Each file below says why."
          ) : (
            <>
              {transfers > 0 && `${transfers} transfer pair${transfers === 1 ? "" : "s"} linked. `}
              {balances > 0 && `${balances} statement balance${balances === 1 ? "" : "s"} recorded for the balance history. `}
              {confirmed > 0 && `${confirmed.toLocaleString("en-US")} recorded from alert emails ${confirmed === 1 ? "was" : "were"} confirmed. `}
              Rules and merchant memory categorized what they could; the rest waits in review.
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-hairline rounded-lg border border-hairline text-sm">
          {results.map((r) => (
            <li key={r.importId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 truncate">{r.name}</span>
              <span className={cn("text-xs text-muted-foreground", r.undone && r.batchId && "line-through", (r.open === "unsure" || r.open === "outdated") && "text-warning")}>
                {r.batchId ? (
                  <>
                    <span className="num text-foreground">{r.imported.toLocaleString("en-US")}</span> imported ·{" "}
                    <span className="num">{r.skipped.toLocaleString("en-US")}</span> skipped
                    {!!r.confirmed && (
                      <>
                        {" "}
                        · <span className="num">{r.confirmed.toLocaleString("en-US")}</span> confirmed
                      </>
                    )}
                    {!!r.balances && (
                      <>
                        {" "}
                        · <span className="num">{r.balances}</span> balance
                        {r.balances === 1 ? "" : "s"}
                      </>
                    )}
                  </>
                ) : (
                  r.note
                )}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        {stopped && !outdated && (
          <Button size="sm" onClick={onContinue}>
            Import the rest ({left} file{left === 1 ? "" : "s"})
          </Button>
        )}
        <Button asChild size="sm" variant={stopped && !outdated ? "outline" : "default"}>
          <Link href="/transactions">View transactions</Link>
        </Button>
        <Button size="sm" variant="outline" onClick={onExit}>
          Import more files
        </Button>
        {undoable > 0 && (
          <Button size="sm" variant="ghost" onClick={onUndo} className="ml-auto">
            <Undo2 /> {undoable === 1 ? "Undo the import" : `Undo all ${undoable} imports`}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
