/**
 * Reads the barcodes on a graded slab's label from a photo, in the browser only: the photo never leaves the device. The
 * browser's own BarcodeDetector when it has one, else zxing-cpp compiled to WebAssembly (`zxing-wasm`), its .wasm file
 * served from /ocr-assets (copied by scripts/copy-ocr.mjs, never fetched from a CDN). `pickCert` then picks the cert.
 */
import { pickCert, type CertRead } from "@/lib/finance/card-scan";
import { decode, ReceiptFileError, type DecodedImage } from "@/lib/receipts/prepare";

/** Barcodes slabs carry: PSA and CGC Code 128 or a QR code, others Code 39, ITF, Data Matrix or PDF417. */
const FORMATS = ["Code128", "Code39", "ITF", "QRCode", "DataMatrix", "PDF417"] as const;
const NATIVE_FORMATS = ["code_128", "code_39", "itf", "qr_code", "data_matrix", "pdf417"];
const MAX_SIDE = 2000;

interface NativeDetector {
  detect(source: ImageBitmapSource): Promise<{ rawValue: string }[]>;
}
type NativeDetectorClass = (new (options: { formats: string[] }) => NativeDetector) & { getSupportedFormats?: () => Promise<string[]> };

function imageDataOf(source: DecodedImage): ImageData {
  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new ReceiptFileError("This browser can't read photos.");
  ctx.drawImage(source, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

async function nativeRead(image: ImageData): Promise<string[]> {
  const Detector = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (!Detector) return [];
  try {
    const supported = (await Detector.getSupportedFormats?.()) ?? NATIVE_FORMATS;
    const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
    if (!formats.length) return [];
    const found = await new Detector({ formats }).detect(image);
    return found.map((b) => b.rawValue).filter(Boolean);
  } catch {
    return [];
  }
}

let prepared = false;
async function wasmRead(image: ImageData): Promise<string[]> {
  const zxing = await import("zxing-wasm/reader");
  if (!prepared) {
    zxing.prepareZXingModule({
      overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? "/ocr-assets/zxing_reader.wasm" : prefix + path) },
    });
    prepared = true;
  }
  const results = await zxing.readBarcodes(image, { formats: [...FORMATS], tryHarder: true, tryRotate: true, tryInvert: true, maxNumberOfSymbols: 8 });
  return results.filter((r) => r.isValid && r.text).map((r) => r.text);
}

/** Every barcode text in a photo of a label. */
export async function readLabelBarcodes(file: File): Promise<string[]> {
  let source: DecodedImage;
  try {
    source = await decode(file);
  } catch {
    throw new ReceiptFileError("This photo can't be read in this browser. Save it as a JPEG, or take a screenshot of it.");
  }
  let image: ImageData;
  try {
    image = imageDataOf(source);
  } finally {
    if ("close" in source && typeof source.close === "function") source.close();
  }
  const native = await nativeRead(image);
  if (pickCert(native)) return native;
  return [...native, ...(await wasmRead(image))];
}

/** The cert in a photo of a slab's label, or null when no barcode there holds one. */
export async function readCertFromPhoto(file: File): Promise<CertRead | null> {
  return pickCert(await readLabelBarcodes(file));
}
