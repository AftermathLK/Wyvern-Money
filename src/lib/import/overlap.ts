import { diffDays } from "@/lib/dates";

/**
 * Duplicates BETWEEN the files of one multi-file import (plain module, browser + tests). Files are
 * looked at in the given order; a row is a duplicate when an earlier file already has it:
 *  - exact: same account, date, amount and description (two exports of one statement period);
 *  - near: same account and amount within `windowDays`, but only where the row's date lies inside
 *    the earlier file's own date range for that account — the two files really cover the same days,
 *    so a coffee just after one statement ends is never taken for one just before.
 * Each earlier row is the twin of at most one later row, so two identical coffees in both files
 * pair up one-to-one. Every row joins the pool once its file is done, duplicates included, so a
 * third overlapping file finds its twin too. Rows of two separate PDF statements are never twins
 * (`separateStatements`).
 */

export interface OverlapRow {
  accountId: string;
  date: string;
  amountCents: number;
  description: string;
}

export interface CrossMatch {
  /** Index of the earlier file and of the row within it. */
  file: number;
  row: number;
  exact: boolean;
}

export const OVERLAP_WINDOW_DAYS = 3;

/**
 * Two statements of one account never list the same transaction. But a purchase made just before
 * one closes can post after it and be printed on the next statement, dated inside the earlier one's
 * period, beside a same-priced purchase there. So a row of a PDF statement is never taken for a
 * duplicate of a row from a separate statement: one closing more than SAME_STATEMENT_DAYS apart. (A
 * re-downloaded copy closes on the same day; an older import's closing is known only from its
 * newest row, a day or two before.)
 */
export const SAME_STATEMENT_DAYS = 7;

export function separateStatements(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && Math.abs(diffDays(a, b)) > SAME_STATEMENT_DAYS;
}

/**
 * Occurrence numbers for the rows of a file that are imported, whose ids are `idFor(fingerprint, n)`:
 * identical rows count up 1, 2, … A number is skipped when its id is `taken` by a row this one is
 * known not to be, so a second identical purchase isn't dropped as a re-import of the first:
 *  - a row of a separate statement (two on one day, one posted before that statement closed, one after);
 *  - a row the review already set against this file: its twin there was left out as a duplicate, so
 *    what is still imported is one more.
 * Any other held id is kept: the same rows sent twice still change nothing.
 */
export function rowOccurrences(fingerprints: string[], idFor: (fingerprint: string, n: number) => string, taken: (id: string) => boolean): number[] {
  const next = new Map<string, number>();
  return fingerprints.map((fp) => {
    let n = next.get(fp) ?? 1;
    while (taken(idFor(fp, n))) n++;
    next.set(fp, n + 1);
    return n;
  });
}

interface Entry {
  file: number;
  row: number;
  date: string;
  desc: string;
  used: boolean;
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function findCrossFileDuplicates(
  files: OverlapRow[][],
  { windowDays = OVERLAP_WINDOW_DAYS, closings = [] }: { windowDays?: number; /** Per file: a PDF statement's closing date. */ closings?: (string | null)[] } = {},
): (CrossMatch | null)[][] {
  const pool = new Map<string, Entry[]>(); // `${account}|${amount}` -> earlier rows
  const ranges = new Map<string, { from: string; to: string }>(); // `${file}|${account}` -> date range
  const result = files.map((rows) => rows.map((): CrossMatch | null => null));

  files.forEach((rows, k) => {
    for (const pass of ["exact", "near"] as const) {
      rows.forEach((r, i) => {
        if (result[k][i]) return;
        const candidates = (pool.get(`${r.accountId}|${r.amountCents}`) ?? []).filter((e) => !e.used && !separateStatements(closings[e.file], closings[k]));
        let best: Entry | undefined;
        if (pass === "exact") {
          const d = norm(r.description);
          best = candidates.find((e) => e.date === r.date && e.desc === d);
        } else {
          let bestGap = Infinity;
          for (const e of candidates) {
            const gap = Math.abs(diffDays(e.date, r.date));
            if (gap > windowDays || gap >= bestGap) continue;
            const range = ranges.get(`${e.file}|${r.accountId}`);
            if (!range || r.date < range.from || r.date > range.to) continue;
            best = e;
            bestGap = gap;
          }
        }
        if (!best) return;
        best.used = true;
        result[k][i] = { file: best.file, row: best.row, exact: pass === "exact" };
      });
    }
    rows.forEach((r, i) => {
      const key = `${r.accountId}|${r.amountCents}`;
      const list = pool.get(key) ?? [];
      list.push({ file: k, row: i, date: r.date, desc: norm(r.description), used: false });
      pool.set(key, list);
      const rk = `${k}|${r.accountId}`;
      const range = ranges.get(rk);
      if (!range) ranges.set(rk, { from: r.date, to: r.date });
      else {
        if (r.date < range.from) range.from = r.date;
        if (r.date > range.to) range.to = r.date;
      }
    });
  });
  return result;
}
