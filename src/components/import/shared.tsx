"use client";

import { FileUp } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { decodeCsv, DELIMITERS, MAX_FILE_BYTES, notCsv, parseCsv, type Delimiter } from "@/lib/import/csv";
import { PdfReadError, readPdfLines } from "@/lib/import/pdf-text";
import { isPlanStatement, parsePlanStatement, PlanStatementError, type PlanStatement } from "@/lib/import/plan-statement";
import { parseStatement, type ParsedStatement } from "@/lib/import/statement";
import { cn } from "@/lib/utils";

export interface LoadedFile {
  name: string;
  text: string;
  rows: string[][];
  delimiter: Delimiter;
  /** Set for a PDF statement (rows come from here; text/rows are empty). */
  statement?: ParsedStatement;
  /** Set for a retirement plan's quarterly statement (a 401(k)'s): it imports as the plan's history. */
  plan?: PlanStatement;
}

const isPdf = (f: File) => f.type === "application/pdf" || /.pdf$/i.test(f.name);

export const DELIMITER_LABEL: Record<Delimiter, string> = { ",": "Comma", ";": "Semicolon", "\t": "Tab", "|": "Pipe" };
export { DELIMITERS };

/** Most files one multi-file import takes at once. */
export const MAX_FILES = 60;

/**
 * Drop zone / file input. Parsing happens here, in the browser — the file is never uploaded. With
 * `onLoadMany`, several files may be chosen (or dropped) at once, and PDF statements are read
 * too (they always go to `onLoadMany`, which knows them).
 */
export function FilePicker({ onLoad, onLoadMany, hint }: { onLoad: (f: LoadedFile) => void; onLoadMany?: (fs: LoadedFile[]) => void; hint: string }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [reading, setReading] = useState<string | null>(null);

  async function parse(file: File): Promise<LoadedFile | string> {
    if (file.size > MAX_FILE_BYTES) return `${file.name} is over 15 MB — split it into smaller files.`;
    if (isPdf(file)) {
      if (!onLoadMany) return `${file.name} is a PDF: import statements on the Transactions tab.`;
      setReading(`Reading ${file.name}…`);
      try {
        const lines = await readPdfLines(await file.arrayBuffer());
        if (isPlanStatement(lines)) return { name: file.name, text: "", rows: [], delimiter: ",", plan: parsePlanStatement(lines) };
        const statement = parseStatement(lines, file.name);
        if (!statement.rows.length) return `No transactions were found in ${file.name}.`;
        return { name: file.name, text: "", rows: [], delimiter: ",", statement };
      } catch (e) {
        return e instanceof PdfReadError || e instanceof PlanStatementError ? `${file.name} ${e.message}` : `${file.name} couldn't be read.`;
      }
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const wrong = notCsv(bytes);
    if (wrong) return `${file.name} ${wrong}`;
    const text = decodeCsv(bytes);
    const parsed = parseCsv(text);
    if (parsed.rows.length < 1) return `${file.name} has no rows.`;
    return { name: file.name, text, ...parsed };
  }

  async function read(list: FileList | null | undefined) {
    const files = [...(list ?? [])].slice(0, onLoadMany ? undefined : 1);
    if (input.current) input.current.value = "";
    if (!files.length || reading) return;
    if (files.length > MAX_FILES) return void toast.error(`Up to ${MAX_FILES} files at once.`);
    const loaded: LoadedFile[] = [];
    try {
      for (const f of files) {
        const res = await parse(f);
        if (typeof res === "string") toast.error(res);
        else loaded.push(res);
      }
    } finally {
      setReading(null);
    }
    if (loaded.length === 1 && !loaded[0].statement && !loaded[0].plan) onLoad(loaded[0]);
    else if (loaded.length && onLoadMany) onLoadMany(loaded);
  }

  return (
    <label
      htmlFor={id}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void read(e.dataTransfer.files);
      }}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-hairline px-6 py-10 text-center transition-colors hover:bg-muted/30",
        over && "border-foreground/40 bg-muted/40",
      )}
    >
      {reading ? <Spinner className="size-6 text-muted-foreground" /> : <FileUp className="size-6 text-muted-foreground" aria-hidden />}
      <span className="text-sm font-medium">
        {reading ?? (onLoadMany ? "Choose CSV files or PDF statements, or drop them here" : "Choose a CSV file or drop it here")}
      </span>
      <span className="max-w-md text-xs text-muted-foreground">{hint}</span>
      <input
        ref={input}
        id={id}
        type="file"
        accept={`.csv,.tsv,.txt,text/csv,text/tab-separated-values${onLoadMany ? ",.pdf,application/pdf" : ""}`}
        multiple={!!onLoadMany}
        className="sr-only"
        onChange={(e) => void read(e.target.files)}
      />
    </label>
  );
}

const NONE = "__none";

/** Pick a column of the file (by header, or "Column n" for header-less files). */
export function ColumnSelect({
  label,
  value,
  onChange,
  headers,
  sample,
  optional,
  required,
}: {
  label: string;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  headers: string[];
  sample: string[] | undefined;
  optional?: boolean;
  required?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
        {required && <span className="text-outflow"> *</span>}
      </Label>
      <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? undefined : v)}>
        <SelectTrigger id={id} size="sm" className={cn("w-full min-w-0 *:data-[slot=select-value]:min-w-0", required && !value && "border-warning/60")}>
          <SelectValue placeholder="Choose a column" />
        </SelectTrigger>
        <SelectContent>
          {(optional || !value) && <SelectItem value={NONE}>{optional ? "Not in this file" : "Choose a column"}</SelectItem>}
          {headers.map((h, i) => (
            <SelectItem key={`${h}-${i}`} value={h}>
              <span className="truncate">{h}</span>
              {/* The sample helps while choosing; the closed trigger shows just the column name. */}
              {sample?.[i] && <span className="ml-1 max-w-40 truncate text-muted-foreground in-data-[slot=select-value]:hidden">· {sample[i]}</span>}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Column refs as profiles store them: header text, or "#n" when the file has no header row. */
export function columnRefs(rows: string[][], hasHeader: boolean): string[] {
  const width = Math.max(0, ...rows.slice(0, 50).map((r) => r.length));
  if (!hasHeader) return Array.from({ length: width }, (_, i) => `#${i + 1}`);
  const seen = new Map<string, number>();
  return Array.from({ length: width }, (_, i) => {
    const raw = (rows[0]?.[i] ?? "").trim() || `#${i + 1}`;
    const n = (seen.get(raw) ?? 0) + 1;
    seen.set(raw, n);
    return n > 1 ? `#${i + 1}` : raw;
  });
}

/** Best-guess column for a field from header names. */
export function guessColumn(headers: string[], patterns: RegExp[], taken: (string | undefined)[] = []): string | undefined {
  for (const re of patterns) {
    const hit = headers.find((h) => re.test(h) && !taken.includes(h));
    if (hit) return hit;
  }
  return undefined;
}
