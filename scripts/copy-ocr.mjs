// Copies the in-browser OCR files (tesseract.js's worker, its WebAssembly core and the English language data) and the
// barcode reader's WebAssembly (zxing-wasm, for slab labels) from node_modules into public/ocr-assets/, so receipts and
// labels are read without fetching anything from a CDN. Run by `npm run
// dev` and `npm run build`; the folder is generated, so it's left out of git, Docker's context and the
// tree fingerprint (the image builds it again from package-lock.json).
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public", "ocr-assets");
const pkgDir = (name) => path.join(root, "node_modules", name);

const files = [
  [path.join(pkgDir("tesseract.js"), "dist", "worker.min.js"), "worker.min.js"],
  // The worker picks one by what the browser supports (LSTM-only recognition).
  ...["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"].map((f) => [path.join(pkgDir("tesseract.js-core"), f), f]),
  [path.join(pkgDir("@tesseract.js-data/eng"), "4.0.0_best_int", "eng.traineddata.gz"), "eng.traineddata.gz"],
  [path.join(pkgDir("zxing-wasm"), "dist", "reader", "zxing_reader.wasm"), "zxing_reader.wasm"],
];

mkdirSync(out, { recursive: true });
let bytes = 0;
for (const [from, name] of files) {
  copyFileSync(from, path.join(out, name));
  bytes += statSync(from).size;
}
console.log(`[copy-ocr] ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB → public/ocr-assets`);
