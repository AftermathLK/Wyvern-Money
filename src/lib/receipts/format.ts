/**
 * Receipt files: limits, type checks and names. Plain module (browser + server), no server imports.
 * A receipt is stored as a JPEG (photos and pictures, re-encoded in the browser) or a PDF.
 */

export const RECEIPT_TYPES = ["image/jpeg", "application/pdf"] as const;
export type ReceiptType = (typeof RECEIPT_TYPES)[number];

/** Largest file stored (a photo is shrunk well below this in the browser first). */
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
/** Receipts one transaction may carry. */
export const MAX_RECEIPTS_PER_TRANSACTION = 10;
/** A photo's longer side after shrinking, in pixels: still sharp enough to read a till receipt. */
export const IMAGE_MAX_SIDE = 2400;
export const JPEG_QUALITY = 0.88;
/** What the file pickers offer. */
export const RECEIPT_ACCEPT = "image/*,application/pdf,.pdf,.heic,.heif";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

/** What the bytes are, whatever the name or the browser says: a JPEG, a PDF, else null. */
export function sniffReceiptType(bytes: Uint8Array): ReceiptType | null {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // A PDF's header may follow a little junk, but must sit within its first 1024 bytes.
  const head = bytes.subarray(0, 1024);
  for (let i = 0; i + 5 <= head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return "application/pdf";
  }
  return null;
}

const EXTENSION: Record<ReceiptType, string> = { "image/jpeg": ".jpg", "application/pdf": ".pdf" };

/**
 * The name shown and used for downloads: no folders, control or reserved characters, at most 120
 * characters, ending in the extension of what it is (a photo re-encoded as JPEG becomes `.jpg`).
 */
export function cleanFileName(name: string, type: ReceiptType): string {
  const ext = EXTENSION[type];
  const base = (name.split(/[\\/]/).pop() ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\.(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?|pdf)$/i, "")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  const stem = [...(base || "receipt")].slice(0, 120 - ext.length).join("").trim() || "receipt";
  return stem + ext;
}

/** `Content-Disposition` for a receipt: an ASCII fallback plus the exact name (RFC 6266 / 5987). */
export function contentDisposition(fileName: string, disposition: "inline" | "attachment" = "inline"): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * A JPEG without what it says about where and how it was taken: APP1 (EXIF, with GPS, and XMP),
 * APP13 (IPTC) and comments go; the picture, its colour profile and its tables stay. Null when the
 * bytes aren't a well-formed JPEG up to the start of its image data.
 */
/** Shown in the browser: only JPEG, the one image type stored. A PDF or any other stored type is a download. */
const INLINE_TYPES: ReadonlySet<string> = new Set(["image/jpeg"]);
const IMAGE_CSP = "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'";
const LOCKED_CSP = "sandbox; default-src 'none'";

/**
 * Headers for a stored receipt or photo file (the three file readers share them): inline only for an allowed image type
 * and when no download is asked for; every other type as an attachment, typed as a PDF or as plain bytes, never as what
 * the row claims. A sandbox CSP on all of them, so even a file a browser renders itself runs nothing.
 */
export function storedFileHeaders(contentType: string, fileName: string, byteLength: number, wantDownload: boolean): Record<string, string> {
  const inline = INLINE_TYPES.has(contentType) && !wantDownload;
  const type = INLINE_TYPES.has(contentType) || contentType === "application/pdf" ? contentType : "application/octet-stream";
  return {
    "Content-Type": type,
    "Content-Length": String(byteLength),
    "Content-Disposition": contentDisposition(fileName, inline ? "inline" : "attachment"),
    "Content-Security-Policy": INLINE_TYPES.has(contentType) ? IMAGE_CSP : LOCKED_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const keep: Uint8Array[] = [bytes.subarray(0, 2)];
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    // Fill bytes (0xFF repeated) may pad between segments.
    let j = i;
    while (j < bytes.length && bytes[j] === 0xff) j++;
    if (j >= bytes.length) return null;
    const marker = bytes[j];
    const start = j - 1;
    // Markers without a length: standalone (TEM, RSTn) and the end of the image.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keep.push(bytes.subarray(start, j + 1));
      i = j + 1;
      continue;
    }
    if (marker === 0xd9) {
      keep.push(bytes.subarray(start, j + 1));
      break;
    }
    if (j + 2 >= bytes.length) return null;
    const length = (bytes[j + 1] << 8) | bytes[j + 2];
    const end = j + 1 + length;
    if (length < 2 || end > bytes.length) return null;
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (marker === 0xda) {
      // Start of scan: the image data runs to the end, whatever follows.
      keep.push(bytes.subarray(start));
      break;
    }
    if (!drop) keep.push(bytes.subarray(start, end));
    i = end;
  }
  const out = new Uint8Array(keep.reduce((n, k) => n + k.length, 0));
  let o = 0;
  for (const k of keep) {
    out.set(k, o);
    o += k.length;
  }
  return out;
}

/** "1.2 MB", "340 KB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const units = ["MB", "GB", "TB"];
  let v = n / (1024 * 1024);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 100 ? 1 : 0)} ${units[i]}`;
}
