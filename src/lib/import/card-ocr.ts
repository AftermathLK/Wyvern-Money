/**
 * Reading a trading card's photo in the browser (browser only): tesseract.js in a Web Worker from this server's
 * /ocr-assets, as for receipts (copied there by scripts/copy-ocr.mjs, never a CDN). The photo never leaves the device
 * for this: only what `readCardLines` makes of its text (the name, the number, a Magic set code) goes to the search.
 *
 * The whole card is read first for its name and whatever else can be read. A card photographed a few degrees off
 * square is then turned straight by the slope of the lines found and read again (a tilt of 2° already loses the name).
 * Last, when the number wasn't among what was read, the band along the card's bottom edge is read again from the
 * photo's own pixels, enlarged, where the number and set code are printed small.
 */
import { EMPTY_READING, readCardLines, type CardReading, type OcrLine } from "@/lib/finance/card-text";
import { decode, ReceiptFileError, toJpeg, type DecodedImage } from "@/lib/receipts/prepare";

export class CardReadError extends Error {}

/** Longer side of the page read first, and of the photo shown beside the matches. */
const READ_MAX_SIDE = 2000;
const PREVIEW_MAX_SIDE = 800;
/** The bottom band is drawn at least this wide (enlarged), and at most BAND_MAX_WIDTH (a large photo's own pixels). */
const BAND_WIDTH = 2400;
const BAND_MAX_WIDTH = 3200;
/** Turned straight from this tilt (radians: about half a degree), up to TILT_MAX (about 12°). */
const TILT_MIN = 0.009;
const TILT_MAX = 0.21;

export interface CardPhotoRead {
  reading: CardReading;
  /** The photo as shown beside the matches: a JPEG object URL, revoked by whoever keeps it. */
  preview: string;
}

type Worker = Awaited<ReturnType<(typeof import("tesseract.js"))["createWorker"]>>;

/** How the photo lies on the page that's read: quarter turns, a small tilt put right, shrunk to READ_MAX_SIDE. */
interface Pose {
  turns: number;
  /** Radians, clockwise. */
  tilt: number;
  /** Page pixels per photo pixel. */
  scale: number;
  width: number;
  height: number;
}
interface Area {
  canvas: HTMLCanvasElement;
  /** Where the area's pixels sit on the page: x = left + px / scale. */
  left: number;
  top: number;
  scale: number;
}

function poseFor(source: DecodedImage, turns: number, tilt: number): Pose {
  const scale = Math.min(1, READ_MAX_SIDE / Math.max(source.width, source.height));
  const w = source.width * scale;
  const h = source.height * scale;
  const a = (turns * Math.PI) / 2 + tilt;
  return {
    turns,
    tilt,
    scale,
    width: Math.round(Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))),
    height: Math.round(Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))),
  };
}

function canvasOf(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new CardReadError("This browser can't read photos.");
  // Corners a turn leaves uncovered are white, not black edges that read as marks.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

/** The photo drawn on the pose's page, after whatever transform the context already has. */
function drawPosed(ctx: CanvasRenderingContext2D, source: DecodedImage, pose: Pose) {
  const w = source.width * pose.scale;
  const h = source.height * pose.scale;
  ctx.translate(pose.width / 2, pose.height / 2);
  ctx.rotate((pose.turns * Math.PI) / 2 + pose.tilt);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, -w / 2, -h / 2, w, h);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** Grey, its darkest and lightest 2% stretched to black and white: faded or dim photos read better. */
function stretchGrey(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    d[i] = g;
    hist[g]++;
  }
  const n = d.length / 4;
  let lo = 0;
  let hi = 255;
  for (let acc = 0; lo < 255 && (acc += hist[lo]) < n * 0.02; ) lo++;
  for (let acc = 0; hi > 0 && (acc += hist[hi]) < n * 0.02; ) hi--;
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, Math.round(((d[i] - lo) * 255) / span)));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
}

function pageOf(source: DecodedImage, pose: Pose): Area {
  const { canvas, ctx } = canvasOf(pose.width, pose.height);
  drawPosed(ctx, source, pose);
  stretchGrey(ctx, canvas.width, canvas.height);
  return { canvas, left: 0, top: 0, scale: 1 };
}

/**
 * A strip of the page (from `top` to `bottom` in its pixels), drawn again from the photo itself so small print keeps the
 * detail the shrunk page lost, and enlarged when the photo is small.
 */
function bandOf(source: DecodedImage, pose: Pose, top: number, bottom: number): Area {
  const h = Math.max(1, bottom - top);
  const width = Math.min(BAND_MAX_WIDTH, Math.max(BAND_WIDTH, pose.width / pose.scale));
  const scale = width / pose.width;
  const { canvas, ctx } = canvasOf(width, h * scale);
  ctx.scale(scale, scale);
  ctx.translate(0, -top);
  drawPosed(ctx, source, pose);
  stretchGrey(ctx, canvas.width, canvas.height);
  return { canvas, left: 0, top, scale };
}

/** The lines read in an area, in page pixels, and the tilt of the text (radians, clockwise; 0 when unclear). */
async function readArea(worker: Worker, area: Area): Promise<{ lines: OcrLine[]; tilt: number }> {
  const { data } = await worker.recognize(area.canvas, {}, { blocks: true, text: false });
  const at = (x: number, edge: number) => edge + x / area.scale;
  const raw = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  const lines = raw.map((l) => ({
    words: l.words.map((w) => ({
      text: w.text,
      confidence: w.confidence,
      x0: at(w.bbox.x0, area.left),
      y0: at(w.bbox.y0, area.top),
      x1: at(w.bbox.x1, area.left),
      y1: at(w.bbox.y1, area.top),
    })),
  }));
  // The slope of clearly read lines of a few words: the median, so a line of artwork doesn't sway it. A line too short
  // to measure (under 60 pixels, the card's text being small in a far shot) is left out.
  const slopes = raw
    .filter((l) => l.confidence >= 50 && l.words.length >= 2 && l.baseline.x1 - l.baseline.x0 >= Math.max(60, area.canvas.width * 0.04))
    .map((l) => Math.atan2(l.baseline.y1 - l.baseline.y0, l.baseline.x1 - l.baseline.x0))
    .sort((a, b) => a - b);
  const tilt = slopes.length >= 2 ? slopes[Math.floor(slopes.length / 2)] : 0;  return { lines, tilt };
}

/** The top and bottom of the text found, so the bottom band follows the card rather than the photo's edges. */
function textSpan(lines: OcrLine[], pageHeight: number): { top: number; bottom: number } {
  const words = lines.flatMap((l) => l.words).filter((w) => w.confidence >= 40);
  if (words.length < 3) return { top: 0, bottom: pageHeight };
  const top = Math.min(...words.map((w) => w.y0));
  const bottom = Math.max(...words.map((w) => w.y1));
  return bottom - top < pageHeight * 0.3 ? { top: 0, bottom: pageHeight } : { top, bottom };
}

/** How much a reading found: the name, the number and a set code count one each. */
const score = (r: CardReading) => (r.name ? 1 : 0) + (r.number ? 1 : 0) + (r.setCode ? 1 : 0);
const needsBottom = (r: CardReading) => !r.number || (r.source === "scryfall" && !r.setCode);

/**
 * Read a card photo on this device: what it says (the name, the number, a set code; empty where nothing was read)
 * and a small copy of it to show beside the matches. Progress from 0 to 1.
 */
export async function readCardPhoto(file: File, onProgress?: (p: number) => void): Promise<CardPhotoRead> {
  if (!file.type.startsWith("image/") && !/\.(jpe?g|png|webp|heic|heif|avif|bmp|gif)$/i.test(file.name)) {
    throw new CardReadError("Choose a photo of the card.");
  }
  let source: DecodedImage;
  try {
    source = await decode(file);
  } catch {
    throw new CardReadError("This photo can't be read in this browser. Save it as a JPEG, or take a screenshot of it.");
  }
  let worker: Worker | null = null;
  try {
    let preview: string;
    try {
      preview = URL.createObjectURL(await toJpeg(source, PREVIEW_MAX_SIDE, 0.85));
    } catch (err) {
      throw new CardReadError(err instanceof ReceiptFileError ? err.message : "This photo couldn't be prepared.");
    }
    const { createWorker, OEM, PSM } = await import("tesseract.js");
    const base = `${window.location.origin}/ocr-assets`;
    let phase = { from: 0, to: 0.4 };
    const next = (to: number) => (phase = { from: phase.to, to });
    try {
      worker = await createWorker("eng", OEM.LSTM_ONLY, {
        workerPath: `${base}/worker.min.js`,
        corePath: base,
        langPath: base,
        workerBlobURL: false,
        logger: (m: { status: string; progress: number }) => {
          if (m.status === "recognizing text") onProgress?.(phase.from + (phase.to - phase.from) * m.progress);
        },
      });
      // Card text is scattered around the artwork: find as much of it as possible, in no set order.
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });

      // A card is upright in a portrait photo; one shot sideways is tried both ways round when nothing was read.
      const turns = source.width > source.height * 1.15 ? [0, 1, 3] : [0];
      let pose = poseFor(source, 0, 0);
      let lines: OcrLine[] = [];
      let tilt = 0;
      let reading: CardReading = { ...EMPTY_READING };
      for (const t of turns) {
        if (t !== 0) next(0.55);
        const p = poseFor(source, t, 0);
        const got = await readArea(worker, pageOf(source, p));
        const read = readCardLines(got.lines);
        if (t === 0 || score(read) > score(reading)) {
          pose = p;
          lines = got.lines;
          tilt = got.tilt;
          reading = read;
        }
        if (score(read)) break;
      }

      // Off square: turned straight and read again, kept unless it found less.
      if (Math.abs(tilt) >= TILT_MIN && Math.abs(tilt) <= TILT_MAX) {
        next(0.8);
        const p = poseFor(source, pose.turns, -tilt);
        const got = await readArea(worker, pageOf(source, p));
        const read = readCardLines(got.lines);
        if (score(read) >= score(reading)) {
          pose = p;
          lines = got.lines;
          reading = read;
        }
      }

      if (needsBottom(reading)) {
        next(1);
        const span = textSpan(lines, pose.height);
        const height = span.bottom - span.top;
        const band = bandOf(source, pose, Math.max(0, span.bottom - height * 0.2), Math.min(pose.height, span.bottom + height * 0.06));
        const more = await readArea(worker, band);
        const both = readCardLines([...lines, ...more.lines]);
        // The band only adds the number and set code: the name stays the whole card's.
        reading = {
          ...reading,
          number: both.number || reading.number,
          setCode: both.setCode || reading.setCode,
          source: both.setCode ? "scryfall" : (reading.source ?? both.source),
        };
      }
      onProgress?.(1);
      return { reading, preview };
    } catch (err) {
      URL.revokeObjectURL(preview);
      if (err instanceof CardReadError) throw err;
      throw new CardReadError("The photo couldn't be read on this device. Type the card's name or number instead.");
    }
  } finally {
    await worker?.terminate().catch(() => undefined);
    if ("close" in source && typeof source.close === "function") source.close();
  }
}
