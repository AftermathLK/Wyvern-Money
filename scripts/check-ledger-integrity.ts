/**
 * Ledger integrity check: read-only plain SQL for split parts that don't add up, broken transfer links,
 * references into another household, rows left by undone imports, files imported twice, imported rows
 * that a feed also has, alert-email doubles, and dates or balances that haven't happened yet. Prints
 * counts per household (never amounts, descriptions or account names) and exits 1 when a `fail` check
 * hits; `warn` checks are worth a look but don't fail. The database connection is read-only, so it
 * cannot change anything.
 *   npm run ledger:check            add -- --ids to list up to 10 row ids per check that hit
 * Docker: docker exec wyvern-money node dist/scripts/ledger-integrity.mjs
 */
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main(): Promise<number> {
  const showIds = process.argv.includes("--ids");
  const { closeDb, makeDbReadOnly } = await import("../src/lib/db");
  makeDbReadOnly();
  const { integrityExitCode, runLedgerIntegrity } = await import("../src/lib/books/ledger-integrity");
  const started = Date.now();
  try {
    const reports = await runLedgerIntegrity();
    let failing = 0;
    let warning = 0;
    for (const h of reports) {
      console.log(`\nHousehold "${h.name}", ${h.today}`);
      for (const c of h.checks) {
        const status = c.count === 0 ? "ok  " : c.severity === "fail" ? "FAIL" : "warn";
        if (c.count && c.severity === "fail") failing++;
        if (c.count && c.severity === "warn") warning++;
        console.log(`  ${status}  ${c.label}: ${c.count}`);
        if (showIds && c.count) console.log(`        ${c.sample.join(" ")}${c.count > c.sample.length ? " …" : ""}`);
      }
    }
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const checks = reports.reduce((n, r) => n + r.checks.length, 0);
    console.log(`\n${checks} checks: ${failing} failing, ${warning} to look at (${secs}s).`);
    return integrityExitCode(reports);
  } finally {
    await closeDb();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error("[ledger-integrity] could not finish:", err instanceof Error ? err.message : err);
    process.exit(2);
  },
);
