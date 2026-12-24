/**
 * Seed the multi-user Demo Mode household.
 *   npm run db:seed              (refuses if users exist)
 *   npm run db:seed -- --reset   (TRUNCATES all data first)
 *   npm run db:seed -- --if-empty  (no-op when users exist; used by the Docker entrypoint)
 * Docker: docker compose exec app node dist/scripts/seed.mjs [--reset]
 */
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main() {
  const { seedDemo, demoAlreadySeeded } = await import("../src/lib/demo/seed");
  const { closeDb } = await import("../src/lib/db");
  const reset = process.argv.includes("--reset");
  const ifEmpty = process.argv.includes("--if-empty");
  const started = Date.now();
  try {
    if (ifEmpty && !reset && (await demoAlreadySeeded())) {
      console.log("[seed] database already has users; skipping demo seed");
      return;
    }
    const res = await seedDemo({ reset, log: (m) => console.log(`[seed] ${m}`) });
    console.log(`\n[seed] Demo Mode ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    console.log(`[seed] ${res.accounts} accounts, ${res.transactions} transactions, ${res.snapshots} balance snapshots`);
    for (const u of res.users) console.log(`[seed] login: ${u.email}  /  ${u.password}  (${u.role})`);
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error("[seed] failed:", err instanceof Error ? err.message : err);
  if (err instanceof Error && err.cause) console.error("[seed] cause:", err.cause);
  process.exit(1);
});
