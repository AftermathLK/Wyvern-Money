import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Either the root db or an open transaction. */
export type DbOrTx = Database | Tx;

const globalForDb = globalThis as unknown as {
  __wyvernSql?: postgres.Sql;
  __wyvernDb?: Database;
  __wyvernReadOnly?: boolean;
};

function createDb(): Database {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env (or set it in docker-compose).");
  }
  const client = postgres(url, {
    max: Number(process.env.DATABASE_POOL_MAX) || 10,
    idle_timeout: 30,
    connect_timeout: 15,
    onnotice: () => {},
    // Every transaction read-only (startup parameter): a write fails instead of happening.
    ...(globalForDb.__wyvernReadOnly ? { connection: { default_transaction_read_only: true } } : {}),
  });
  globalForDb.__wyvernSql = client;
  return drizzle(client, { schema });
}

/**
 * For scripts that promise not to change anything (the books check): call before the first query, and
 * the database itself refuses every write on this process's connections.
 */
export function makeDbReadOnly(): void {
  if (globalForDb.__wyvernDb) throw new Error("makeDbReadOnly() must run before the first query.");
  globalForDb.__wyvernReadOnly = true;
}

/** Lazily-created singleton (safe during `next build`, survives dev HMR). */
export function getDb(): Database {
  if (!globalForDb.__wyvernDb) globalForDb.__wyvernDb = createDb();
  return globalForDb.__wyvernDb;
}

export const db: Database = new Proxy({} as Database, {
  get(_target, prop) {
    const real = getDb();
    const value = Reflect.get(real, prop, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
});

/** The raw postgres.js client, for streaming reads (cursors) that Drizzle doesn't expose. */
export function getSqlClient(): postgres.Sql {
  getDb();
  return globalForDb.__wyvernSql!;
}

export async function closeDb(): Promise<void> {
  await globalForDb.__wyvernSql?.end({ timeout: 5 });
  globalForDb.__wyvernSql = undefined;
  globalForDb.__wyvernDb = undefined;
}

export { schema };
