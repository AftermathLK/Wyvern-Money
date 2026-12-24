// Writes public/third-party-notices.txt: the licences of everything the built app contains (the npm packages it runs on, what Next
// bundles, the fonts, and the OCR and barcode engines inside their WebAssembly), then Wyvern Money's own. Settings links to it, and
// it goes wherever the image goes. Run by `npm run dev` and `npm run build`; generated from node_modules, so it's left out of git,
// Docker's context and the tree fingerprint, like public/ocr-assets.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8").replace(/\r\n?/g, "\n").trim();
const LICENCE_FILE = /^(licen[cs]e|copying|copyright|notice)/i;
/** Tools for building, except those whose output ends up in the app's stylesheet. */
const BUILT_IN = new Set(["node_modules/tailwindcss", "node_modules/tw-animate-css"]);

/** Licence texts for packages that only name theirs. */
const NAMED = {
  MIT: `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation
files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy,
modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  Unlicense: `This is free and unencumbered software released into the public domain. Its authors dedicate any and all copyright interest in
it to the public domain and provide it "as is", without warranty of any kind. More at https://unlicense.org`,
};

// libvips, the image library Next resizes pictures with: another package on every system, so not always one installed here.
NAMED["LGPL-3.0-or-later"] = `${read("scripts/licences/LGPL-3.0.txt")}\n\n${read("scripts/licences/GPL-3.0.txt")}`;

/** Inside other packages' WebAssembly and data files, which don't name them. */
const INSIDE = [
  { name: "Tesseract OCR (inside tesseract.js-core)", by: "Google Inc. and the Tesseract authors, https://github.com/tesseract-ocr/tesseract", licence: "Apache-2.0" },
  { name: "Tesseract's English language data (eng.traineddata)", by: "Google Inc., https://github.com/tesseract-ocr/tessdata_best", licence: "Apache-2.0" },
  { name: "ZXing-C++ (inside zxing-wasm)", by: "the ZXing-C++ authors, https://github.com/zxing-cpp/zxing-cpp", licence: "Apache-2.0" },
  {
    name: "Leptonica (inside tesseract.js-core)",
    text: `Copyright (C) 2001-2020 Leptonica.  All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following
conditions are met:
1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS \`\`AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING,
BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT
SHALL ANY CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING,
BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING
IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
  },
];

/** Licence text -> who it covers. The same text under several names is printed once. */
const texts = new Map();
/** Licence name -> packages that only name it. */
const named = new Map();
const add = (map, key, who) => map.set(key, [...(map.get(key) ?? []), who]);
/** "Apache-2.0 AND LGPL-3.0-or-later" -> both. */
const parts = (licence) => String(licence ?? "unknown").replace(/[()]/g, "").split(/ (?:AND|OR) /);
/** Every licence of what this app may be built with, on any system. */
const expected = new Map();
const licenceTexts = (dir) =>
  readdirSync(path.join(root, dir), { withFileTypes: true })
    .filter((f) => f.isFile() && LICENCE_FILE.test(f.name))
    .map((f) => read(`${dir}/${f.name}`))
    .filter(Boolean);

let packages = 0;
for (const [dir, pkg] of Object.entries(JSON.parse(read("package-lock.json")).packages)) {
  if (!dir || (pkg.dev && !BUILT_IN.has(dir))) continue;
  const who = `${dir.slice(dir.lastIndexOf("node_modules/") + "node_modules/".length)} ${pkg.version}`;
  // The lock file also lists other systems' optional builds: only what is installed here is in the app. The image is built on another
  // system than the one people develop on, so a licence that would be missing there is found here.
  if (!existsSync(path.join(root, dir, "package.json"))) {
    for (const licence of parts(pkg.license)) add(expected, licence, who);
    continue;
  }
  packages++;
  const own = licenceTexts(dir);
  for (const text of own) add(texts, text, who);
  // What a package of ready-made libraries says is inside it, and under which licences.
  const readme = path.join(dir, "README.md");
  const inside = existsSync(path.join(root, readme)) && /^## Licensing\n[\s\S]*third-party libraries[\s\S]*/m.exec(read(readme))?.[0];
  if (inside) add(texts, inside, who);
  if (own.length) continue;
  const { author, homepage, license } = JSON.parse(read(`${dir}/package.json`));
  const by = [typeof author === "string" ? author : author?.name, homepage].filter(Boolean).join(", ");
  for (const licence of parts(pkg.license ?? license)) add(named, licence, by ? `${who} (${by})` : who);
}
const bundled = "node_modules/next/dist/compiled";
const folders = (dir) =>
  readdirSync(path.join(root, dir), { withFileTypes: true })
    .filter((f) => f.isDirectory())
    .flatMap((f) => [`${dir}/${f.name}`, ...folders(`${dir}/${f.name}`)]);
for (const dir of folders(bundled)) for (const text of licenceTexts(dir)) add(texts, text, `${dir.slice(bundled.length + 1)} (inside next)`);
for (const i of INSIDE) {
  if (i.text) add(texts, i.text, i.name);
  else add(named, i.licence, `${i.name} (${i.by})`);
}
NAMED["Apache-2.0"] = [...texts.keys()].find((t) => /^Apache License\s+Version 2\.0/.test(t) && t.includes("END OF TERMS AND CONDITIONS"));

const line = "=".repeat(100);
const section = (names, text) => `${line}\n${names.join("\n")}\n${"-".repeat(100)}\n\n${text}\n`;
const unknown = [...named, ...expected].filter(([licence]) => !NAMED[licence]);
if (unknown.length) throw new Error(`[notices] no licence text for: ${unknown.map(([l, who]) => `${who.join(", ")} (${l})`).join("; ")}`);

writeFileSync(
  path.join(root, "public", "third-party-notices.txt"),
  [
    "Wyvern Money is free software under the GNU Affero General Public License, version 3, without any warranty.",
    "Its text is at the end of this file. The app also contains the software below, each under its own licence.\n",
    ...[...texts].map(([text, who]) => section([...new Set(who)], text)),
    ...[...named].map(([licence, who]) => section(who, `${licence}\n\n${NAMED[licence]}`)),
    section(["Wyvern Money"], read("LICENSE")),
  ].join("\n"),
);
console.log(`[notices] ${packages} packages, ${texts.size + named.size} licence texts → public/third-party-notices.txt`);
