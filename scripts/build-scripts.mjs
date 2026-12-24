// Bundle the TypeScript maintenance scripts (migrate, seed, books check, ledger integrity, password reset) into self-contained ESM files for the
// production Docker image, which ships without tsx or devDependencies.
import { build } from "esbuild";

await build({
  entryPoints: {
    migrate: "scripts/migrate.ts",
    seed: "scripts/seed.ts",
    "books-check": "scripts/books-check.ts",
    "ledger-integrity": "scripts/check-ledger-integrity.ts",
    "reset-password": "scripts/reset-password.ts",
  },
  outdir: "dist/scripts",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: false,
  legalComments: "eof",
  tsconfig: "tsconfig.json",
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: "info",
});
