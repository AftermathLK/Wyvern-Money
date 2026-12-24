// Regenerate every app icon from the brand artwork: `node scripts/make-icons.mjs [source.png]`.
// Uses the `sharp` that Next.js installs. The default source, scripts/icon-source.png, is the artwork as
// delivered: a 1024px canvas holding a rounded tile (x 180–842, y 172–849, ~140px corners) with a drop
// shadow. Everything is cut from the tile's inner square (inset past the rounded corners, so neither the
// canvas nor the shadow comes along) and re-extended with the tile's own edge colour where an icon needs
// more room. Writes public/icons/*.png (favicon-64.png: browser tab) and src/app/favicon.ico.
import { mkdirSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const src = process.argv[2] ?? "scripts/icon-source.png";
const INNER = { left: 228, top: 228, width: 566, height: 566 }; // inside the tile, clear of its corners
const EXTEND = 48; // inner square + 48px each side = the tile's own 662px width
const RADIUS = 140 / 662; // the artwork's corner radius as a fraction of the tile

const rounded = (size, frac) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${size * frac}" fill="#fff"/></svg>`,
  );
const png = (img) => img.png({ compressionLevel: 9 }).toBuffer();
const resized = (buf, size) => sharp(buf).resize(size, size, { kernel: "lanczos3" });
/** The tile with its rounded corners, transparent outside them. */
const tile = async (base, size, frac = RADIUS) => png(resized(base, size).composite([{ input: rounded(size, frac), blend: "dest-in" }]));

const inner = await sharp(src).removeAlpha().extract(INNER).png().toBuffer();
const full = await sharp(inner).extend({ top: EXTEND, bottom: EXTEND, left: EXTEND, right: EXTEND, extendWith: "copy" }).png().toBuffer();

mkdirSync("public/icons", { recursive: true });
writeFileSync("public/icons/icon-512.png", await tile(full, 512));
writeFileSync("public/icons/icon-192.png", await tile(full, 192));
// iOS rounds the corners itself and turns transparency black: an opaque full square.
writeFileSync("public/icons/apple-touch-icon.png", await png(resized(full, 180)));

// Maskable: the mark must stay inside the central circle of radius 40% (the tail tip ends at ~37%).
const MASKABLE = 512;
const scaled = 370;
const pad = (MASKABLE - scaled) / 2;
const maskable = await png(sharp(await png(resized(inner, scaled))).extend({ top: pad, bottom: pad, left: pad, right: pad, extendWith: "copy" }));
writeFileSync("public/icons/maskable-512.png", maskable);
writeFileSync("public/icons/maskable-192.png", await png(resized(maskable, 192)));

// Browser tab: a tighter tile (the inner square) so the mark stays legible at 16–32px.
writeFileSync("public/icons/favicon-64.png", await tile(inner, 64, 0.2));
const icoSizes = [16, 32, 48];
const icoPngs = await Promise.all(icoSizes.map((s) => tile(inner, s, 0.2)));
const header = Buffer.alloc(6 + 16 * icoPngs.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icoPngs.length, 4);
let offset = header.length;
icoPngs.forEach((buf, n) => {
  const e = 6 + 16 * n;
  header.writeUInt8(icoSizes[n], e);
  header.writeUInt8(icoSizes[n], e + 1);
  header.writeUInt16LE(1, e + 4); // planes
  header.writeUInt16LE(32, e + 6); // bits per pixel
  header.writeUInt32LE(buf.length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += buf.length;
});
writeFileSync("src/app/favicon.ico", Buffer.concat([header, ...icoPngs]));

// Notification badge (Android status bar): a white silhouette of the mark on transparent. Alpha is the
// colour distance to the tile's background, a plane fitted to tile-white samples.
const { data, info } = await sharp(inner).raw().toBuffer({ resolveWithObject: true });
const W = info.width;
const samples = [];
let [x0, y0, x1, y1] = [W, W, -1, -1];
for (let y = 0; y < W; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    const l = (r + g + b) / 3;
    if (sat > 30 || l < 215) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    else if (sat < 12 && l > 232 && x % 7 === 0 && y % 7 === 0) samples.push([x, y, r, g, b]);
  }
}
const det3 = (m) =>
  m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
/** Least-squares plane v = a + b·x + c·y through one colour channel of the samples. */
function plane(c) {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const B = [0, 0, 0];
  for (const s of samples) {
    const v = [1, s[0], s[1]];
    for (let i = 0; i < 3; i++) {
      B[i] += v[i] * s[c];
      for (let j = 0; j < 3; j++) A[i][j] += v[i] * v[j];
    }
  }
  const D = det3(A);
  return [0, 1, 2].map((k) => det3(A.map((row, i) => row.map((v, j) => (j === k ? B[i] : v)))) / D);
}
const planes = [plane(2), plane(3), plane(4)];
const rgba = Buffer.alloc(W * W * 4, 255);
for (let y = 0; y < W; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    let d2 = 0;
    for (let c = 0; c < 3; c++) d2 += (data[i + c] - (planes[c][0] + planes[c][1] * x + planes[c][2] * y)) ** 2;
    rgba[(y * W + x) * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, (Math.sqrt(d2) - 16) / 44)));
  }
}
const silhouette = await png(sharp(rgba, { raw: { width: W, height: W, channels: 4 } }).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }));
const clear = { r: 0, g: 0, b: 0, alpha: 0 };
writeFileSync(
  "public/icons/badge-96.png",
  await png(sharp(silhouette).resize(84, 84, { fit: "contain", background: clear }).extend({ top: 6, bottom: 6, left: 6, right: 6, background: clear })),
);
console.log("Icons written: public/icons/*.png, src/app/favicon.ico");
