/**
 * Programmatic migration runner. Used by `npm run db:migrate` (tsx) and by the Docker entrypoint
 * (bundled to dist/scripts/migrate.mjs). Retries while PostgreSQL is starting.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { getEncryptionKey } from "../src/lib/crypto";
import { renameAccentedMerchants } from "../src/lib/finance/merchant-backfill";
import { loggableError } from "../src/lib/log-error";

if (existsSync(".env")) process.loadEnvFile(".env");

async function waitForDatabase(url: string, attempts = 30): Promise<postgres.Sql> {
  for (let i = 1; i <= attempts; i++) {
    const client = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 5 });
    try {
      await client`select 1`;
      return client;
    } catch (err) {
      await client.end({ timeout: 1 }).catch(() => {});
      if (i === attempts) throw err;
      console.log(`[migrate] database not ready (${(err as Error).message}); retry ${i}/${attempts}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error("unreachable");
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  // Said here, before anything is stored: found later, it would only be a save that fails.
  if (process.env.APP_ENCRYPTION_KEY) getEncryptionKey();
  const migrationsFolder = process.env.MIGRATIONS_DIR?.trim() || path.resolve(process.cwd(), "drizzle");
  const client = await waitForDatabase(url);
  const db = drizzle(client);
  const started = Date.now();
  await migrate(db, { migrationsFolder });
  console.log(`[migrate] migrations applied from ${migrationsFolder} in ${Date.now() - started}ms`);
  const renamed = await db.transaction((tx) => renameAccentedMerchants(tx));
  if (renamed) console.log(`[migrate] read the names of ${renamed} transactions again, accented letters included`);
  await client.end({ timeout: 5 });
}

main().catch((err) => {
  const { message, cause, ...rest } = loggableError(err);
  console.error(`[migrate] failed: ${message ?? "unknown error"}${cause ? ` (${cause})` : ""}`, rest);
  process.exit(1);
});
