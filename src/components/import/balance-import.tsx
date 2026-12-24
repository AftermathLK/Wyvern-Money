"use client";

import { AlertTriangle, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { commitBalancesImportAction, previewBalancesImportAction } from "@/lib/actions/imports";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { ImportPageData } from "@/lib/data/imports";
import { dayLabel } from "@/lib/dates";
import { DATE_FORMAT_LABEL, DATE_FORMATS, detectDateFormats, mapBalances, resolveColumn, writesDecimalComma, type DateFormat, type DayRow } from "@/lib/import/csv";
import { useSaveOnce } from "@/lib/use-save-once";
import { cn } from "@/lib/utils";
import { ColumnSelect, columnRefs, FilePicker, guessColumn, type LoadedFile } from "./shared";

/** Historical balances (one row per day) for net-worth backfill. */
export function BalanceImport({ data }: { data: ImportPageData }) {
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [accountId, setAccountId] = useState("");
  const [hasHeader, setHasHeader] = useState(true);
  const [decimalComma, setDecimalComma] = useState(false);
  const [dateFormat, setDateFormat] = useState<DateFormat>("YYYY-MM-DD");
  const [cols, setCols] = useState<{ date?: string; balance?: string }>({});
  const [owedPositive, setOwedPositive] = useState(true);
  /** The person's choice for days with several balances; null = the file's own order decides. */
  const [dayRow, setDayRow] = useState<DayRow | null>(null);
  const [mode, setMode] = useState<"keep" | "replace">("keep");
  const [overlap, setOverlap] = useState<number | null>(null);
  const [result, setResult] = useState<{ written: number; inserted: number; replaced: number } | null>(null);
  const [busy, startBusy] = useTransition();
  const saveOnce = useSaveOnce();

  const account = data.accounts.find((a) => a.id === accountId);
  const headers = useMemo(() => (file ? columnRefs(file.rows, hasHeader) : []), [file, hasHeader]);
  const rawHeaders = file && hasHeader ? file.rows[0].map((h) => h.trim()) : null;
  const sample = file ? file.rows[hasHeader ? 1 : 0] : undefined;

  const dateFormats = useMemo(() => {
    if (!file || !cols.date) return [];
    const idx = resolveColumn(cols.date, rawHeaders);
    return detectDateFormats(file.rows.slice(hasHeader ? 1 : 0, 200).map((r) => r[idx] ?? ""));
  }, [file, cols.date, hasHeader, rawHeaders]);

  const mapped = useMemo(
    () =>
      file && cols.date && cols.balance
        ? mapBalances(
            file.rows,
            { date: cols.date, balance: cols.balance },
            { hasHeader, dateFormat, decimalComma, negate: !!account?.isLiability && owedPositive, dayRow },
          )
        : null,
    [file, cols, hasHeader, dateFormat, decimalComma, account, owedPositive, dayRow],
  );
  // Several balances on a day, and nothing says which came last: the person picks before anything is checked.
  const mustPick = !!mapped && mapped.severalDays > 0 && !mapped.fileDayRow && !dayRow;

  function load(f: LoadedFile) {
    setFile(f);
    setResult(null);
    setOverlap(null);
    setDayRow(null);
    const refs = columnRefs(f.rows, true);
    const date = guessColumn(refs, [/date/i]);
    const balance = guessColumn(refs, [/balance|value|amount/i], [date]);
    setCols({ date, balance });
    if (balance) {
      const at = resolveColumn(balance, f.rows[0].map((h) => h.trim()));
      setDecimalComma(writesDecimalComma(f.rows.slice(1, 200).map((r) => r[at] ?? "")));
    }
    if (date) {
      const idx = resolveColumn(date, f.rows[0].map((h) => h.trim()));
      const formats = detectDateFormats(f.rows.slice(1, 200).map((r) => r[idx] ?? ""));
      if (formats[0]) setDateFormat(formats[0]);
    }
  }

  function check() {
    if (!mapped?.rows.length || !accountId) return;
    startBusy(async () => {
      const res = await callAction(() => previewBalancesImportAction({ accountId, rows: mapped.rows.map(({ date, balanceCents }) => ({ date, balanceCents })) }), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      setOverlap(res.data.overlap);
    });
  }

  function commit() {
    if (!mapped?.rows.length || !accountId || !file) return;
    startBusy(async () => {
      const res = await saveOnce((saveId) => commitBalancesImportAction({
        accountId,
        rows: mapped.rows.map(({ date, balanceCents }) => ({ date, balanceCents })),
        mode,
        fileName: file.name,
        totalRows: mapped.rows.length + mapped.problems.length,
      }, saveId));
      if (!res.ok) return void toast.error(res.error);
      setResult(res.data);
    });
  }

  if (result) {
    return (
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle2 className="size-5 text-inflow" /> Saved {result.written.toLocaleString("en-US")} daily balance{result.written === 1 ? "" : "s"}
          </CardTitle>
          <CardDescription>
            {result.inserted.toLocaleString("en-US")} new day{result.inserted === 1 ? "" : "s"}
            {result.replaced > 0 && `, ${result.replaced.toLocaleString("en-US")} replaced`}. Net-worth charts include them now. Undo it from Settings › Data &amp; backup.
          </CardDescription>
        </CardHeader>
        <CardFooter className="gap-2">
          <Button asChild size="sm">
            <Link href="/overview">See net worth</Link>
          </Button>
          <Button size="sm" variant="outline" onClick={() => (setResult(null), setFile(null), setOverlap(null))}>
            Import another file
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <div className="grid gap-6">
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle>Account</CardTitle>
          <CardDescription>Balance history fills in net worth before an account was linked. It never changes today’s balance.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Select value={accountId} onValueChange={(v) => (setAccountId(v), setOverlap(null))}>
            <SelectTrigger size="sm" className={cn("w-full sm:w-80", !accountId && "border-warning/60")} aria-label="Account">
              <SelectValue placeholder="Choose an account" />
            </SelectTrigger>
            <SelectContent>
              {data.accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {account?.isLiability && (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={owedPositive} onCheckedChange={(v) => (setOwedPositive(v), setOverlap(null))} />
              The file shows what’s owed as positive numbers
            </label>
          )}
        </CardContent>
      </Card>

      {!file ? (
        <FilePicker onLoad={load} hint="Two columns are enough: a date and the account’s balance at the end of that day. Several rows for one day? The day’s last balance counts, whether the file starts with the oldest or the newest." />
      ) : (
        <Card className="border-hairline">
          <CardHeader>
            <CardTitle className="truncate">{file.name}</CardTitle>
            <CardDescription>Which columns hold the date and the balance?</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={hasHeader} onCheckedChange={(v) => (setHasHeader(v), setCols({}), setDayRow(null), setOverlap(null))} /> First row is column names
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={decimalComma} onCheckedChange={(v) => (setDecimalComma(v), setOverlap(null))} /> Decimal comma (1.234,56)
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <ColumnSelect label="Date" required value={cols.date} onChange={(v) => (setCols((c) => ({ ...c, date: v })), setDayRow(null), setOverlap(null))} headers={headers} sample={sample} />
              <div className="grid gap-1.5">
                <Label className="text-xs text-muted-foreground">Date format</Label>
                <Select value={dateFormat} onValueChange={(v) => (setDateFormat(v as DateFormat), setDayRow(null), setOverlap(null))}>
                  <SelectTrigger size="sm" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DATE_FORMATS.map((f) => (
                      <SelectItem key={f} value={f} disabled={cols.date ? !dateFormats.includes(f) : false}>
                        {DATE_FORMAT_LABEL[f]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <ColumnSelect label="Balance" required value={cols.balance} onChange={(v) => (setCols((c) => ({ ...c, balance: v })), setOverlap(null))} headers={headers} sample={sample} />
            </div>

            {mapped && (
              <div className="grid gap-2 rounded-lg bg-muted/30 p-3 text-sm">
                {mapped.rows.length > 0 ? (
                  <p>
                    <span className="num">{mapped.rows.length.toLocaleString("en-US")}</span> day{mapped.rows.length === 1 ? "" : "s"} from{" "}
                    <span className="num">{dayLabel(mapped.rows[0].date, true)}</span> to <span className="num">{dayLabel(mapped.rows.at(-1)!.date, true)}</span> · first{" "}
                    <Money cents={mapped.rows[0].balanceCents} tone="balance" currency={account?.currency} />, last <Money cents={mapped.rows.at(-1)!.balanceCents} tone="balance" currency={account?.currency} />
                  </p>
                ) : (
                  <p className="text-warning">No rows could be read with these settings.</p>
                )}
                {mapped.problems.length > 0 && (
                  <p className="flex items-center gap-1.5 text-xs text-warning">
                    <AlertTriangle className="size-3.5" /> {mapped.problems.length.toLocaleString("en-US")} row{mapped.problems.length === 1 ? "" : "s"} can’t be read (first: line{" "}
                    {mapped.problems[0].line}, {mapped.problems[0].message})
                  </p>
                )}
              </div>
            )}

            {mapped && mapped.severalDays > 0 && (
              <div className="grid gap-2">
                <p className="text-sm">
                  <span className="num">{mapped.severalDays.toLocaleString("en-US")}</span> day{mapped.severalDays === 1 ? " has" : "s have"} more than one balance.{" "}
                  {mapped.fileDayRow === null
                    ? "The file’s dates don’t show which one came last, so pick it:"
                    : `The file starts with the ${mapped.fileDayRow === "top" ? "newest" : "oldest"} day, so the ${mapped.fileDayRow} row should be the end of the day:`}
                </p>
                <RadioGroup
                  value={dayRow ?? mapped.fileDayRow ?? ""}
                  onValueChange={(v) => (setDayRow(v as DayRow), setOverlap(null))}
                  className="gap-2"
                  aria-label="Which balance counts on a day with several"
                >
                  <label className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value="top" /> Use each day’s top row
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value="bottom" /> Use each day’s bottom row
                  </label>
                </RadioGroup>
              </div>
            )}

            {overlap !== null && (
              <div className="grid gap-2">
                <p className="text-sm">
                  {overlap === 0 ? (
                    "None of these days has a balance yet."
                  ) : (
                    <>
                      <span className="num">{overlap.toLocaleString("en-US")}</span> of these days already have a balance.
                    </>
                  )}
                </p>
                {overlap > 0 && (
                  <RadioGroup value={mode} onValueChange={(v) => setMode(v as "keep" | "replace")} className="gap-2">
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="keep" /> Keep the balances already recorded (fill gaps only)
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="replace" /> Replace them with the file’s values (undo restores them)
                    </label>
                  </RadioGroup>
                )}
              </div>
            )}
          </CardContent>
          <CardFooter className="justify-end gap-2 border-t border-hairline pt-4">
            <Button variant="ghost" size="sm" onClick={() => (setFile(null), setOverlap(null))}>
              Choose another file
            </Button>
            {overlap === null ? (
              <Button size="sm" onClick={check} disabled={busy || !accountId || !mapped?.rows.length || mustPick}>
                {busy && <Spinner />} Check
              </Button>
            ) : (
              <Button size="sm" onClick={commit} disabled={busy}>
                {busy && <Spinner />} Import balances
              </Button>
            )}
          </CardFooter>
        </Card>
      )}
    </div>
  );
}

