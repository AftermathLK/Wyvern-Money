/**
 * Reading a receipt in the browser (browser only): a PDF's own text through pdf.js, or a photo's through tesseract.js
 * running in a Web Worker from this server's /ocr-assets (copied there by scripts/copy-ocr.mjs, never a CDN). Nothing
 * is uploaded for this: the text stays on the device and only the person's checked figures are saved.
 */
import { PdfReadError, readPdfLines } from "./pdf-text";
import { readReceiptText, type ReceiptReading } from "./receipt-text";

export class ReceiptReadError extends Error {}

/** The text of a prepared receipt (a JPEG from `prepareReceiptFile`, or a PDF), with progress from 0 to 1. */
export async function receiptText(blob: Blob, isPdf: boolean, onProgress?: (p: number) => void): Promise<string> {
  if (isPdf) {
    try {
      const lines = await readPdfLines(await blob.arrayBuffer());
      return lines.map((l) => l.text).join("\n");
    } catch (err) {
      if (err instanceof PdfReadError) throw new ReceiptReadError("This PDF has no text to read (a scan?). Take a photo of it instead, or type the figures.");
      throw new ReceiptReadError("This PDF couldn't be read. Type the figures instead.");
    }
  }
  const { createWorker, OEM } = await import("tesseract.js");
  const base = `${window.location.origin}/ocr-assets`;
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  try {
    worker = await createWorker("eng", OEM.LSTM_ONLY, {
      workerPath: `${base}/worker.min.js`,
      corePath: base,
      langPath: base,
      workerBlobURL: false,
      logger: (m: { status: string; progress: number }) => {
        if (m.status === "recognizing text") onProgress?.(m.progress);
      },
    });
    const { data } = await worker.recognize(blob);
    return data.text;
  } catch {
    throw new ReceiptReadError("The receipt couldn't be read on this device. Type the figures instead.");
  } finally {
    await worker?.terminate().catch(() => undefined);
  }
}

/** Read a prepared receipt into suggested figures. */
export async function readReceipt(blob: Blob, isPdf: boolean, today: string, onProgress?: (p: number) => void): Promise<ReceiptReading> {
  return readReceiptText(await receiptText(blob, isPdf, onProgress), today);
}
