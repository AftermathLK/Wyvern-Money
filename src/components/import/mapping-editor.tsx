"use client";

import { AlertTriangle } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ImportProfileView } from "@/lib/data/imports";
import type { ImportMapping } from "@/lib/db/schema/types";
import { DATE_FORMAT_LABEL, DATE_FORMATS, type DateFormat, type Delimiter } from "@/lib/import/csv";
import { dateFormatsIn, decimalCommaIn, type Options } from "./mapping";
import { ColumnSelect, columnRefs, DELIMITER_LABEL, DELIMITERS, type LoadedFile } from "./shared";

/** A card's payments come out as money spent: offer to switch "Positive amounts are". */
export function ReversedSignsNote({ onSwitch }: { onSwitch: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
      <span className="flex min-w-0 flex-1 basis-64 items-start gap-1.5">
        <AlertTriangle className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
        <span>
          The signs look reversed for a credit card or loan: purchases would be imported as money in, and payments as spending. Check “Positive amounts are”.
        </span>
      </span>
      <Button size="sm" variant="outline" onClick={onSwitch}>
        Switch signs
      </Button>
    </div>
  );
}

/**
 * Which column is which, for one file (or the first file of a group sharing a format). Controlled:
 * every change goes out through `onChange`; a separator change through `onDelimiter`, because the
 * caller re-reads its file(s) with the new separator.
 */
export function MappingEditor({
  file,
  alike,
  opts,
  mapping,
  profiles,
  onChange,
  onApplyProfile,
  onDelimiter,
}: {
  file: LoadedFile;
  /** Every file read with these columns, when there are several. */
  alike?: LoadedFile[];
  opts: Options;
  mapping: ImportMapping;
  profiles: ImportProfileView[];
  onChange: (next: { opts: Options; mapping: ImportMapping }) => void;
  onApplyProfile: (p: ImportProfileView) => void;
  onDelimiter: (d: Delimiter) => void;
}) {
  const headers = useMemo(() => columnRefs(file.rows, opts.hasHeader), [file, opts.hasHeader]);
  const sample = file.rows[opts.hasHeader ? 1 : 0];
  const files = useMemo(() => alike ?? [file], [alike, file]);
  const dateFormats = useMemo(() => dateFormatsIn(files, mapping.date, opts.hasHeader), [files, mapping.date, opts.hasHeader]);

  const setOpts = (patch: Partial<Options>) => onChange({ opts: { ...opts, ...patch }, mapping });

  function setColumn(field: keyof ImportMapping, ref: string | undefined) {
    const next = { ...mapping, [field]: ref ?? (field === "date" || field === "description" ? "" : undefined) };
    let nextOpts = opts;
    if (field === "date" && ref) {
      const formats = dateFormatsIn(files, ref, opts.hasHeader);
      if (formats.length && !formats.includes(opts.dateFormat)) nextOpts = { ...opts, dateFormat: formats[0] };
    }
    if (/^(amount|debit|credit)$/.test(field) && ref && !opts.decimalComma && decimalCommaIn(file, { date: "", description: "", [field]: ref }, opts.hasHeader)) nextOpts = { ...opts, decimalComma: true };
    onChange({ opts: nextOpts, mapping: next });
  }

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        {profiles.length > 0 && (
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Saved mapping</Label>
            <Select value="" onValueChange={(id) => onApplyProfile(profiles.find((p) => p.id === id)!)}>
              <SelectTrigger size="sm" className="w-44">
                <SelectValue placeholder="Apply a mapping…" />
              </SelectTrigger>
              <SelectContent>
                {profiles.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <label className="flex items-center gap-2 pb-1 text-sm">
          <Switch checked={opts.hasHeader} onCheckedChange={(v) => onChange({ opts: { ...opts, hasHeader: v }, mapping: { date: "", description: "" } })} />
          First row is column names
        </label>
        <div className="grid gap-1.5">
          <Label className="text-xs text-muted-foreground">Separator</Label>
          <Select value={opts.delimiter} onValueChange={(v) => onDelimiter(v as Delimiter)}>
            <SelectTrigger size="sm" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DELIMITERS.map((d) => (
                <SelectItem key={d} value={d}>
                  {DELIMITER_LABEL[d]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <label className="flex items-center gap-2 pb-1 text-sm">
          <Switch checked={opts.decimalComma} onCheckedChange={(v) => setOpts({ decimalComma: v })} />
          Decimal comma (1.234,56)
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ColumnSelect label="Date" required value={mapping.date || undefined} onChange={(v) => setColumn("date", v)} headers={headers} sample={sample} />
        <div className="grid gap-1.5">
          <Label className="text-xs text-muted-foreground">Date format</Label>
          <Select value={opts.dateFormat} onValueChange={(v) => setOpts({ dateFormat: v as DateFormat })}>
            <SelectTrigger size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DATE_FORMATS.map((f) => (
                <SelectItem key={f} value={f} disabled={mapping.date ? !dateFormats.includes(f) : false}>
                  {DATE_FORMAT_LABEL[f]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {dateFormats.length > 1 && <p className="text-[11px] text-warning">These dates fit more than one format — check the preview below.</p>}
        </div>
        <ColumnSelect label="Description" required value={mapping.description || undefined} onChange={(v) => setColumn("description", v)} headers={headers} sample={sample} />
      </div>

      <div className="grid gap-3">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={opts.amountMode}
          onValueChange={(v) => v && setOpts({ amountMode: v as Options["amountMode"] })}
          aria-label="Amount columns"
          className="justify-start"
        >
          <ToggleGroupItem value="single">One amount column</ToggleGroupItem>
          <ToggleGroupItem value="debit_credit">Separate debit &amp; credit columns</ToggleGroupItem>
        </ToggleGroup>
        {opts.amountMode === "single" ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <ColumnSelect label="Amount" required value={mapping.amount} onChange={(v) => setColumn("amount", v)} headers={headers} sample={sample} />
            <div className="grid gap-1.5 lg:col-span-2">
              <Label className="text-xs text-muted-foreground">Positive amounts are</Label>
              <Select value={opts.invertAmounts ? "out" : "in"} onValueChange={(v) => setOpts({ invertAmounts: v === "out" })}>
                <SelectTrigger size="sm" className="w-full sm:w-80">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="in">Money in — purchases are negative (most bank exports)</SelectItem>
                  <SelectItem value="out">Money out — purchases are positive (many card exports)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <ColumnSelect label="Debit (money out)" required value={mapping.debit} onChange={(v) => setColumn("debit", v)} headers={headers} sample={sample} />
            <ColumnSelect label="Credit (money in)" required value={mapping.credit} onChange={(v) => setColumn("credit", v)} headers={headers} sample={sample} />
          </div>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ColumnSelect label="Category" optional value={mapping.category} onChange={(v) => setColumn("category", v)} headers={headers} sample={sample} />
        <ColumnSelect label="Account" optional value={mapping.account} onChange={(v) => setColumn("account", v)} headers={headers} sample={sample} />
        <ColumnSelect label="Notes" optional value={mapping.notes} onChange={(v) => setColumn("notes", v)} headers={headers} sample={sample} />
      </div>
    </div>
  );
}
