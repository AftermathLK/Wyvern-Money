/**
 * Running a multi-file import file by file (plain module, browser). When the server stops answering the run stops there: what is
 * settled stays settled, and going on later sends only the rest, starting with the file whose answer was lost.
 */

/**
 * `unsure`: sent, but no answer came back, so it may be imported; `outdated`: refused, the app was updated while the page was
 * open, so this page can't go on; `waiting`: not sent. None = settled.
 */
export type OpenState = "unsure" | "outdated" | "waiting";

export interface FileOutcome {
  open?: OpenState;
}

/**
 * Send the files that aren't settled yet, in order, and stop at the first that stays open. `prior` = an earlier run's
 * outcomes (same files, same order). `send` gets the outcomes settled so far; it must answer, never throw, for a lost answer.
 */
export async function runInTurn<F, R extends FileOutcome>(
  files: F[],
  prior: R[] | null,
  waiting: (file: F) => R,
  send: (file: F, index: number, settled: R[]) => Promise<R>,
): Promise<R[]> {
  const out = prior ? [...prior] : files.map(waiting);
  for (const [n, file] of files.entries()) {
    if (!out[n].open) continue;
    out[n] = await send(
      file,
      n,
      out.filter((r) => !r.open),
    );
    if (out[n].open) break;
  }
  return out;
}
