import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cleanFileName, contentDisposition, formatBytes, isUuid, sniffReceiptType, storedFileHeaders, stripJpegMetadata } from "@/lib/receipts/format";

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** A segment: FF marker, big-endian length (counting itself), payload. */
const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];

const SOI = [0xff, 0xd8];
const JFIF = seg(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const EXIF = seg(0xe1, [...ascii("Exif"), 0, 0, ...ascii("GPS 51.5N 0.12W camera")]);
const XMP = seg(0xe1, ascii("http://ns.adobe.com/xap/1.0/ <x:xmpmeta/>"));
const ICC = seg(0xe2, [...ascii("ICC_PROFILE"), 0, 1, 1, 9, 9]);
const IPTC = seg(0xed, ascii("Photoshop 3.0 caption"));
const COMMENT = seg(0xfe, ascii("taken at home"));
const DQT = seg(0xdb, [0, ...Array(64).fill(1)]);
const SOS = seg(0xda, [1, 1, 0, 0, 63, 0]);
const DATA = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const EOI = [0xff, 0xd9];
const jpeg = (...parts: number[][]) => new Uint8Array(parts.flat());

describe("sniffReceiptType", () => {
  test("by the bytes, not the name", () => {
    assert.equal(sniffReceiptType(jpeg(SOI, JFIF, SOS, DATA, EOI)), "image/jpeg");
    assert.equal(sniffReceiptType(new Uint8Array(ascii("%PDF-1.7\n%..."))), "application/pdf");
    assert.equal(sniffReceiptType(new Uint8Array([0x0a, 0x0a, ...ascii("%PDF-1.4")])), "application/pdf", "a little junk first");
    assert.equal(sniffReceiptType(new Uint8Array([...Array(1100).fill(0x20), ...ascii("%PDF-1.4")])), null, "header past 1024 bytes");
    assert.equal(sniffReceiptType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), null, "a PNG is converted in the browser first");
    assert.equal(sniffReceiptType(new Uint8Array(ascii("<html><script>"))), null);
    assert.equal(sniffReceiptType(new Uint8Array(ascii("<svg onload=x>"))), null);
    assert.equal(sniffReceiptType(new Uint8Array()), null);
  });
});

describe("stripJpegMetadata", () => {
  test("drops EXIF, XMP, IPTC and comments; keeps the picture, its profile and tables", () => {
    const out = stripJpegMetadata(jpeg(SOI, JFIF, EXIF, XMP, ICC, IPTC, COMMENT, DQT, SOS, DATA, EOI));
    assert.deepEqual(out, jpeg(SOI, JFIF, ICC, DQT, SOS, DATA, EOI));
    const text = new TextDecoder("latin1").decode(out!);
    assert.ok(!text.includes("GPS") && !text.includes("xmpmeta") && !text.includes("at home"));
  });

  test("a JPEG without metadata comes back unchanged", () => {
    const clean = jpeg(SOI, JFIF, DQT, SOS, DATA, EOI);
    assert.deepEqual(stripJpegMetadata(clean), clean);
  });

  test("fill bytes and markers without a length", () => {
    const padded = jpeg(SOI, [0xff, 0xff], EXIF, [0xff, 0x01], DQT, SOS, DATA, EOI);
    assert.deepEqual(stripJpegMetadata(padded), jpeg(SOI, [0xff, 0x01], DQT, SOS, DATA, EOI));
  });

  test("broken files are refused", () => {
    assert.equal(stripJpegMetadata(new Uint8Array(ascii("%PDF-1.4"))), null, "not a JPEG");
    assert.equal(stripJpegMetadata(jpeg(SOI, [0xff, 0xe1, 0x00, 0x40, 1, 2])), null, "a segment longer than the file");
    assert.equal(stripJpegMetadata(jpeg(SOI, [0x12, 0x34])), null, "no marker where one belongs");
    assert.equal(stripJpegMetadata(jpeg(SOI, [0xff, 0xe0, 0x00, 0x01])), null, "a length below 2");
  });
});

describe("cleanFileName", () => {
  test("keeps a readable name with the stored type's extension", () => {
    assert.equal(cleanFileName("IMG_2041.HEIC", "image/jpeg"), "IMG_2041.jpg");
    assert.equal(cleanFileName("Screenshot 2026-12-07 at 10.15.png", "image/jpeg"), "Screenshot 2026-12-07 at 10.15.jpg");
    assert.equal(cleanFileName("Home Depot receipt.pdf", "application/pdf"), "Home Depot receipt.pdf");
    assert.equal(cleanFileName("Café – reçu.PDF", "application/pdf"), "Café – reçu.pdf");
  });

  test("no folders, reserved or control characters", () => {
    assert.equal(cleanFileName("C:\\Users\\me\\Desktop\\bill.pdf", "application/pdf"), "bill.pdf");
    assert.equal(cleanFileName("../../etc/passwd", "application/pdf"), "passwd.pdf");
    assert.equal(cleanFileName('a<b>c:"d|e?f*\u0007g.jpg', "image/jpeg"), "abcdefg.jpg");
    assert.equal(cleanFileName("   ...   ", "image/jpeg"), "receipt.jpg");
    assert.equal(cleanFileName("", "application/pdf"), "receipt.pdf");
  });

  test("at most 120 characters, extension included", () => {
    const name = cleanFileName(`${"x".repeat(300)}.pdf`, "application/pdf");
    assert.equal(name.length, 120);
    assert.ok(name.endsWith("x.pdf"));
  });
});

describe("contentDisposition", () => {
  test("an ASCII fallback and the exact UTF-8 name", () => {
    assert.equal(contentDisposition("receipt.pdf"), `inline; filename="receipt.pdf"; filename*=UTF-8''receipt.pdf`);
    assert.equal(
      contentDisposition('Café "reçu" (1).jpg', "attachment"),
      `attachment; filename="Caf_ _re_u_ (1).jpg"; filename*=UTF-8''Caf%C3%A9%20%22re%C3%A7u%22%20%281%29.jpg`,
    );
  });
});

describe("helpers", () => {
  test("uuids and sizes", () => {
    assert.ok(isUuid("0604e1f4-b5e8-4ca8-9d6d-3f250acce00a"));
    assert.ok(!isUuid("../0604e1f4-b5e8-4ca8-9d6d-3f250acce00a"));
    assert.equal(formatBytes(900), "900 B");
    assert.equal(formatBytes(348_160), "340 KB");
    assert.equal(formatBytes(1_258_291), "1.2 MB");
    assert.equal(formatBytes(250 * 1024 ** 2), "250 MB");
    assert.equal(formatBytes(3.5 * 1024 ** 4), "3.5 TB");
  });
});

describe("serving a stored file", () => {
  test("a JPEG shows inline, sandboxed, unless a download is asked for", () => {
    const h = storedFileHeaders("image/jpeg", "receipt.jpg", 1234, false);
    assert.equal(h["Content-Type"], "image/jpeg");
    assert.match(h["Content-Disposition"], /^inline/);
    assert.match(h["Content-Security-Policy"], /^sandbox; default-src 'none'; img-src 'self'/);
    assert.equal(h["X-Content-Type-Options"], "nosniff");
    assert.equal(h["Content-Length"], "1234");
    assert.match(storedFileHeaders("image/jpeg", "receipt.jpg", 1, true)["Content-Disposition"], /^attachment/);
  });

  test("a PDF is always a download under a locked-down CSP", () => {
    const h = storedFileHeaders("application/pdf", "statement.pdf", 10, false);
    assert.equal(h["Content-Type"], "application/pdf");
    assert.match(h["Content-Disposition"], /^attachment/);
    assert.equal(h["Content-Security-Policy"], "sandbox; default-src 'none'");
  });

  test("any other stored type is plain bytes to save, never what the row claims", () => {
    for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml", "image/png"]) {
      const h = storedFileHeaders(type, "x", 1, false);
      assert.equal(h["Content-Type"], "application/octet-stream", type);
      assert.match(h["Content-Disposition"], /^attachment/, type);
      assert.equal(h["Content-Security-Policy"], "sandbox; default-src 'none'", type);
    }
  });
});
