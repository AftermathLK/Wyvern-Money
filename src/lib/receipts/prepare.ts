/**
 * Readies a chosen file for upload, in the browser only. A photo or picture (JPEG, PNG, WebP, HEIC
 * where the browser can read it) is drawn again as a JPEG at most IMAGE_MAX_SIDE pixels on its longer
 * side: smaller, upright, and without EXIF (no location). A PDF goes as it is.
 */
import { IMAGE_MAX_SIDE, JPEG_QUALITY, MAX_RECEIPT_BYTES, formatBytes } from "./format";

export class ReceiptFileError extends Error {}

const PDF_NAME = /\.pdf$/i;
const IMAGE_NAME = /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i;

export type DecodedImage = CanvasImageSource & { width: number; height: number };

/** A photo drawn upright (EXIF orientation applied). */
export async function decode(file: File): Promise<DecodedImage> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // Safari reads HEIC through <img> but not always through createImageBitmap.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return Object.assign(img, { width: img.naturalWidth, height: img.naturalHeight });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Drawn again as a JPEG at most `maxSide` pixels on its longer side (no EXIF, so no location). */
export async function toJpeg(source: DecodedImage, maxSide: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ReceiptFileError("This browser can't prepare photos.");
  // Transparent pictures (screenshots of e-receipts) get a white page, not a black one.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new ReceiptFileError("This photo couldn't be prepared.");
  return blob;
}

export async function prepareReceiptFile(file: File): Promise<{ blob: Blob; name: string }> {
  if (file.type === "application/pdf" || PDF_NAME.test(file.name)) {
    if (file.size > MAX_RECEIPT_BYTES) throw new ReceiptFileError(`${file.name} is ${formatBytes(file.size)}; PDFs can be 10 MB at most.`);
    return { blob: file, name: file.name };
  }
  if (!file.type.startsWith("image/") && !IMAGE_NAME.test(file.name)) {
    throw new ReceiptFileError(`${file.name}: only photos and PDFs can be attached.`);
  }
  let source: Awaited<ReturnType<typeof decode>>;
  try {
    source = await decode(file);
  } catch {
    throw new ReceiptFileError(`${file.name} can't be read in this browser. Save it as a JPEG, or take a screenshot of it.`);
  }
  try {
    let blob = await toJpeg(source, IMAGE_MAX_SIDE, JPEG_QUALITY);
    if (blob.size > MAX_RECEIPT_BYTES) blob = await toJpeg(source, 1600, 0.75);
    if (blob.size > MAX_RECEIPT_BYTES) throw new ReceiptFileError(`${file.name} is too large even after shrinking it.`);
    return { blob, name: file.name };
  } finally {
    if ("close" in source && typeof source.close === "function") source.close();
  }
}

/** A collection card photo for the AI to read: at most 1280 px, about 300 KB, base64 (no EXIF). */
export async function prepareCardPhoto(file: File): Promise<string> {
  if (!file.type.startsWith("image/") && !IMAGE_NAME.test(file.name)) throw new ReceiptFileError("Choose a photo of the card.");
  let source: DecodedImage;
  try {
    source = await decode(file);
  } catch {
    throw new ReceiptFileError("This photo can't be read in this browser. Save it as a JPEG, or take a screenshot of it.");
  }
  try {
    let blob = await toJpeg(source, 1280, 0.85);
    if (blob.size > 900_000) blob = await toJpeg(source, 960, 0.75);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  } finally {
    if ("close" in source && typeof source.close === "function") source.close();
  }
}
