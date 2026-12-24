import type { PdfCell, PdfLine } from "./statement";

/**
 * A PDF's text layer as positioned lines (browser; `groupLines` and `pageItems` are also used by
 * tests in Node). pdf.js runs in a Web Worker and only reads text: nothing is rendered or uploaded.
 */

export interface PdfTextItem {
  str: string;
  /** Left edge and width, in PDF points. */
  x: number;
  w: number;
  /** Baseline, measured from the top of the page. */
  y: number;
  h: number;
}

/** Fewer text items than this per page means a scanned (image-only) statement. */
export const MIN_ITEMS_PER_PAGE = 5;

interface TextSource {
  numPages: number;
  getPage(n: number): Promise<{ getViewport(o: { scale: number }): { height: number }; getTextContent(): Promise<{ items: unknown[] }> }>;
}

/** Text items of every page, top-down coordinates. */
export async function pageItems(doc: TextSource): Promise<PdfTextItem[][]> {
  const pages: PdfTextItem[][] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { height } = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items: PdfTextItem[] = [];
    for (const it of content.items as { str?: string; transform?: number[]; width?: number; height?: number }[]) {
      if (typeof it.str !== "string" || !it.str.trim() || !it.transform) continue;
      items.push({ str: it.str, x: it.transform[4], y: height - it.transform[5], w: it.width ?? 0, h: it.height ?? 0 });
    }
    pages.push(items);
  }
  return pages;
}

/** Items on (nearly) the same baseline become one line, left to right; overprinted copies (fake bold) are dropped. */
export function groupLines(pages: PdfTextItem[][]): PdfLine[] {
  const out: PdfLine[] = [];
  pages.forEach((items, p) => {
    const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
    let current: PdfTextItem[] = [];
    let y = Number.NaN;
    const flush = () => {
      if (!current.length) return;
      const cells: PdfCell[] = [];
      for (const it of current.sort((a, b) => a.x - b.x)) {
        if (cells.some((c) => c.text === it.str.trim() && Math.abs(c.x - it.x) < 1.5)) continue;
        cells.push({ x: it.x, x2: it.x + it.w, text: it.str.trim() });
      }
      out.push({ page: p + 1, y, cells, text: cells.map((c) => c.text).join(" ") });
      current = [];
    };
    for (const it of sorted) {
      const tolerance = Math.max(2, Math.min(it.h, 12) * 0.3);
      if (!current.length || Math.abs(it.y - y) > tolerance) {
        flush();
        y = it.y;
      }
      current.push(it);
    }
    flush();
  });
  return out;
}

export class PdfReadError extends Error {}

/**
 * Read a PDF file's text in the browser, in a worker of its own that is shut down afterwards.
 * Throws `PdfReadError` with the end of a sentence about the file ("… is password-protected").
 */
export async function readPdfLines(data: ArrayBuffer): Promise<PdfLine[]> {
  const pdfjs = await import("pdfjs-dist");
  const port = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" });
  const worker = pdfjs.PDFWorker.create({ port });
  const task = pdfjs.getDocument({ data: new Uint8Array(data), worker, verbosity: 0 });
  try {
    let doc: Awaited<typeof task.promise>;
    try {
      doc = await task.promise;
    } catch (e) {
      if (e instanceof Error && e.name === "PasswordException")
        throw new PdfReadError("is password-protected. Save a copy without the password and try again.");
      throw new PdfReadError("couldn't be opened as a PDF.");
    }
    const pages = await pageItems(doc);
    const items = pages.reduce((n, p) => n + p.length, 0);
    if (items < MIN_ITEMS_PER_PAGE * pages.length) {
      throw new PdfReadError("has no readable text (it's a scanned image). Download the statement as a CSV file from your bank instead.");
    }
    return groupLines(pages);
  } finally {
    await task.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}
