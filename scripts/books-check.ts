/**
 * Books check: read-only tests of the rules the app's figures rest on (split parts add up, linked
 * transfers cancel, Overview / Reports / Budget match plain SQL, net worth, investment growth). Prints
 * pass or fail with counts, never amounts, and exits 1 when anything fails. The database connection is
 * read-only, so it cannot change anything.
 *   npm run books:check
 * Docker: docker compose exec app node dist/scripts/books-check.mjs   (Unraid: docker exec wyvern-money …)
 */
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main(): Promise<number> {
  const { closeDb, makeDbReadOnly } = await import("../src/lib/db");
  makeDbReadOnly();
  const { runBooksCheck } = await import("../src/lib/books/check");
  const started = Date.now();
  let failed = 0;
  let total = 0;
  try {
    const line = (c: { name: string; checked: number; unit: string; failed: number; where: string[]; more: boolean }, indent: string) => {
      total++;
      if (c.failed) failed++;
      const count = c.failed ? `${c.failed} of ${c.checked} ${c.unit} off` : `${c.checked} ${c.unit}`;
      const where = c.where.length ? `  (${c.where.join(", ")}${c.more ? ", …" : ""})` : "";
      console.log(`${indent}${c.failed ? "FAIL" : "pass"}  ${c.name}: ${count}${where}`);
    };
    const reports = await runBooksCheck();
    for (const h of reports) {
      console.log(`\nHousehold "${h.name}", ${h.today}`);
      for (const c of h.checks) line(c, "  ");
      for (const p of h.people) {
        console.log(`  ${p.name} (${p.role})`);
        for (const c of p.checks) line(c, "    ");
      }
    }
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(failed ? `\n${failed} of ${total} checks failed (${secs}s).` : `\nAll ${total} checks passed (${secs}s).`);
    return failed ? 1 : 0;
  } finally {
    await closeDb();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error("[books-check] could not finish:", err instanceof Error ? err.message : err);
    process.exit(2);
  },
);
