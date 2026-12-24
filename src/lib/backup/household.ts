// Cron-safe (no `server-only`): the scheduled backup job builds files from the scheduler.
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { aiKeyAad } from "@/lib/ai/categorizer";
import { emailPasswordAad } from "@/lib/email/aad";
import { paperlessTokenAad } from "@/lib/paperless/aad";
import { valuationKeyAad } from "@/lib/property/valuation";
import { psaTokenAad } from "@/lib/market/psa";
import type { AuthContext } from "@/lib/auth/access";
import { totpSecretAad } from "@/lib/auth/totp";
import { decryptString, encryptString } from "@/lib/crypto";
import { db, getSqlClient, type Tx } from "@/lib/db";
import { allowLockedChanges, quietHistory } from "@/lib/db/actor";
import { households, type ProviderId, users } from "@/lib/db/schema";
import { loggableError } from "@/lib/log-error";
import { notify } from "@/lib/notify/engine";
import { connectionCredentialsAad, providerConfigAad } from "@/lib/providers/config";
import { BACKUP_FORMAT } from "@/lib/legacy-names";
import { BACKUP_EXTENSION, BackupFormatError, openBackup, sealBackup } from "./format";
import { upgradeRestoredRows } from "./upgrades";
import { renameAccentedMerchants } from "@/lib/finance/merchant-backfill";

/**
 * Whole-household backup: every row the household owns, read in one consistent snapshot and
 * written as exact Postgres jsonb text (numerics and bigints never pass through JS numbers).
 *
 * Plaintext (before gzip + encryption): line 1 is the manifest JSON, then one line per chunk:
 * `<table>\t<jsonb array>`, then `@secrets\t<json array>` (see SECRETS). jsonb and JSON text never
 * contain a raw newline or tab.
 */

interface TableSpec {
  name: string;
  /** Row filter; `$1` is the household id. */
  where: string;
  /** Self-references, filled in after every chunk of the table is in. */
  deferred?: string[];
}

const HH = "t.household_id = $1";
const VIA_ACCOUNT = "t.account_id in (select id from accounts where household_id = $1)";

/**
 * Parents before children. Left out on purpose: sessions and login attempts (everyone signs in
 * again), AI access tokens (credentials too: a restore revokes them), pending invites, push subscriptions (bound to devices), instance settings and the
 * global quote and collectible price caches.
 */
const TABLES: TableSpec[] = [
  { name: "households", where: "t.id = $1" },
  { name: "users", where: HH },
  { name: "notification_preferences", where: "t.user_id in (select id from users where household_id = $1)" },
  // Public keys only: a restore on the same address keeps everyone's passkeys working.
  { name: "passkeys", where: HH },
  { name: "provider_configs", where: HH },
  { name: "connections", where: HH },
  { name: "sync_logs", where: HH },
  { name: "accounts", where: HH, deferred: ["merged_into_id"] },
  { name: "account_members", where: VIA_ACCOUNT },
  { name: "account_balance_snapshots", where: VIA_ACCOUNT },
  { name: "category_groups", where: HH },
  { name: "categories", where: HH },
  { name: "budget_allocations", where: HH },
  { name: "import_batches", where: HH },
  { name: "reconciliations", where: HH },
  { name: "transactions", where: HH, deferred: ["transfer_pair_id"] },
  { name: "transaction_changes", where: HH },
  { name: "transaction_splits", where: "t.transaction_id in (select id from transactions where household_id = $1)" },
  { name: "transaction_aliases", where: HH },
  // The list of receipts, not their files: those stay in the receipts folder (RECEIPTS_DIR), keyed by
  // these ids, so a restore on the same server finds them again; elsewhere they show as missing.
  { name: "transaction_receipts", where: HH },
  { name: "expected_refunds", where: HH },
  // Collection items, and the lists of their photos and cost receipts (files beside the receipts, kept out of the
  // file the same way), then the cost lines that point at those receipts.
  { name: "collection_items", where: HH },
  { name: "collection_photos", where: HH },
  { name: "collection_receipts", where: HH },
  { name: "collection_costs", where: HH },
  { name: "transfer_reviews", where: HH },
  { name: "holdings", where: VIA_ACCOUNT },
  { name: "holding_snapshots", where: VIA_ACCOUNT },
  { name: "recurring_series", where: HH },
  { name: "goals", where: HH },
  { name: "goal_accounts", where: "t.goal_id in (select id from goals where household_id = $1)" },
  { name: "saved_reports", where: HH },
  { name: "rules", where: HH },
  { name: "merchant_memory", where: HH },
  { name: "ai_settings", where: HH },
  { name: "valuation_settings", where: HH },
  { name: "collection_settings", where: HH },
  { name: "import_profiles", where: HH },
  { name: "paystubs", where: HH },
  { name: "planned_bonuses", where: HH },
  { name: "retirement_plans", where: HH },
  { name: "investment_targets", where: HH },
  { name: "contribution_settings", where: HH },
  { name: "paperless_links", where: HH },
  { name: "email_links", where: HH },
  { name: "email_cards", where: HH },
  { name: "email_messages", where: HH },
  { name: "notifications", where: HH },
];
const TABLE_ORDER = new Map(TABLES.map((t, i) => [t.name, i]));

/**
 * Columns encrypted with this server's APP_ENCRYPTION_KEY. Their rows are copied unchanged; the
 * backup also carries each value decrypted (protected by the passphrase like everything else), and a
 * restore re-encrypts it with the restoring server's key after the rows are in, so plaintext never
 * reaches the database. Each table has a household_id column. The AAD must match the code that
 * reads the column; a new encrypted column belongs here or a restore elsewhere can't read it.
 * One that doesn't open with this server's key (set before the key changed) stays as stored, and the backup says so: `what`.
 */
interface SecretSpec {
  table: string;
  /** Unique row key within the household. */
  key: string;
  column: string;
  /** What a person knows it as. */
  what: string;
  aad: (row: Record<string, unknown>) => string;
}
const str = (v: unknown) => (typeof v === "string" ? v : "");
const SECRETS: SecretSpec[] = [
  { table: "users", key: "id", column: "totp_secret_encrypted", what: "two-factor sign-ins", aad: (r) => totpSecretAad(str(r.id)) },
  {
    table: "provider_configs",
    key: "id",
    column: "encrypted_config",
    what: "bank data providers' keys",
    aad: (r) => providerConfigAad(str(r.household_id), str(r.provider) as ProviderId),
  },
  { table: "connections", key: "id", column: "encrypted_credentials", what: "bank connections", aad: (r) => connectionCredentialsAad(str(r.id)) },
  { table: "ai_settings", key: "household_id", column: "encrypted_api_key", what: "the AI key", aad: (r) => aiKeyAad(str(r.household_id)) },
  { table: "valuation_settings", key: "household_id", column: "encrypted_api_key", what: "the RentCast key", aad: (r) => valuationKeyAad(str(r.household_id)) },
  { table: "collection_settings", key: "household_id", column: "encrypted_psa_token", what: "the PSA key", aad: (r) => psaTokenAad(str(r.household_id)) },
  { table: "paperless_links", key: "user_id", column: "encrypted_token", what: "Paperless links", aad: (r) => paperlessTokenAad(str(r.user_id)) },
  { table: "email_links", key: "user_id", column: "encrypted_password", what: "alert mailboxes", aad: (r) => emailPasswordAad(str(r.user_id)) },
];

/** Which saved keys and sign-ins couldn't be read, from their tables: "bank connections (2)", "the AI key". */
function unreadableSettings(tables: readonly string[]): string[] {
  return SECRETS.flatMap((s) => {
    const n = tables.filter((t) => t === s.table).length;
    return n ? [n > 1 ? `${s.what} (${n})` : s.what] : [];
  });
}

const SECRETS_LINE = "@secrets";
const secretsSchema = z.array(z.object({ table: z.string(), key: z.string(), column: z.string(), value: z.string() }));
type BackupSecret = z.infer<typeof secretsSchema>[number];
const CHUNK_ROWS = 2000;
const RESTORE_LOCK = 7274630042;

const manifestSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(2),
  createdAt: z.string(),
  createdBy: z.object({ id: z.string(), name: z.string() }),
  household: z.object({ id: z.uuid(), name: z.string() }),
  /** Applied migrations when the backup was made (null: unknown). */
  migrations: z.number().int().nullable(),
  members: z.array(z.object({ name: z.string(), role: z.string() })),
  tables: z.array(
    z.object({
      name: z.string(),
      columns: z.array(z.string().regex(/^[a-z_][a-z0-9_]*$/)),
      rows: z.number().int().min(0),
    }),
  ),
  /** Entries on the @secrets line. */
  secrets: z.number().int().min(0),
  /** The tables of encrypted values the server couldn't read (one entry each), so copied as stored. Older files don't say. */
  unreadable: z.array(z.string()).default([]),
});
type Manifest = z.infer<typeof manifestSchema>;

async function appliedMigrations(): Promise<number | null> {
  try {
    const rows = await db.execute<{ n: number }>(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    return Number(rows[0]?.n ?? 0);
  } catch {
    return null; // schema pushed without migrations (dev)
  }
}

function fileDate(d: Date) {
  return d.toISOString().slice(0, 10);
}

// -------------------------------------------------------------------------------------------------
// Export
// -------------------------------------------------------------------------------------------------

/**
 * `notifyMembers: false` is for scheduled backups: members were told once, when the owner turned
 * them on, instead of every night.
 */
export async function buildHouseholdBackup(
  auth: AuthContext,
  passphrase: string,
  opts: { notifyMembers?: boolean } = {},
): Promise<{ file: Buffer; fileName: string; unreadable: string[] }> {
  const hid = auth.user.householdId;
  const migrations = await appliedMigrations();
  const chunks: string[] = [];
  const tables: Manifest["tables"] = [];
  let household = { id: hid, name: "" };
  let members: Manifest["members"] = [];
  const secrets: BackupSecret[] = [];
  const unreadable: string[] = [];

  await getSqlClient().begin("isolation level repeatable read read only", async (tx) => {
    for (const t of TABLES) {
      const cols = await tx<{ column_name: string }[]>`
        select column_name from information_schema.columns
        where table_schema = 'public' and table_name = ${t.name} order by ordinal_position`;
      let rows = 0;
      // Table names and filters are constants above; the household id is a bound parameter.
      const cursor = tx.unsafe<{ j: string }[]>(`select to_jsonb(t)::text as j from "${t.name}" t where ${t.where}`, [hid]).cursor(CHUNK_ROWS);
      for await (const batch of cursor) {
        rows += batch.length;
        chunks.push(`${t.name}\t[${batch.map((r) => r.j).join(",")}]`);
      }
      tables.push({ name: t.name, columns: cols.map((c) => c.column_name), rows });
    }
    for (const s of SECRETS) {
      const rows = await tx.unsafe<{ r: string }[]>(
        `select to_jsonb(t)::text as r from "${s.table}" t where t.household_id = $1 and t."${s.column}" is not null`,
        [hid],
      );
      for (const { r } of rows) {
        const row = JSON.parse(r) as Record<string, unknown>;
        try {
          secrets.push({ table: s.table, key: str(row[s.key]), column: s.column, value: decryptString(str(row[s.column]), s.aad(row)) });
        } catch {
          unreadable.push(s.table); // copied as stored: exactly as unreadable after a restore as it is now
        }
      }
    }
    const [h] = await tx<{ name: string }[]>`select name from households where id = ${hid}`;
    household = { id: hid, name: h?.name ?? "" };
    members = await tx<{ name: string; role: string }[]>`
      select display_name as name, role::text as role from users where household_id = ${hid} order by created_at`;
  });

  const createdAt = new Date();
  const manifest: Manifest = {
    format: BACKUP_FORMAT,
    version: 2,
    createdAt: createdAt.toISOString(),
    createdBy: { id: auth.user.id, name: auth.user.displayName },
    household,
    migrations,
    members: members.map((m) => ({ name: m.name, role: m.role })),
    tables,
    secrets: secrets.length,
    unreadable,
  };
  if (unreadable.length) console.warn(`[backup] ${unreadable.length} stored secret(s) can't be decrypted with this server's key; copied as they are`);
  const plaintext = Buffer.from([JSON.stringify(manifest), ...chunks, `${SECRETS_LINE}\t${JSON.stringify(secrets)}`].join("\n"), "utf8");
  const made = { file: await sealBackup(plaintext, passphrase), fileName: `wyvern-money-backup-${fileDate(createdAt)}${BACKUP_EXTENSION}`, unreadable: unreadableSettings(unreadable) };
  if (opts.notifyMembers === false) return made;

  const others = await db.select({ id: users.id }).from(users).where(eq(users.householdId, hid));
  await notify({
    householdId: hid,
    userIds: others.map((u) => u.id).filter((id) => id !== auth.user.id),
    type: "security",
    severity: "info",
    title: "Household backup downloaded",
    body: `${auth.user.displayName} downloaded an encrypted backup of the whole household, personal accounts included. It opens only with the passphrase they chose.`,
    url: "/settings/data",
  }).catch((err) => console.error("[backup] export notification failed", loggableError(err)));

  return made;
}

// -------------------------------------------------------------------------------------------------
// Inspect / restore
// -------------------------------------------------------------------------------------------------

export interface BackupSummary {
  householdName: string;
  createdAt: string;
  createdBy: string;
  members: { name: string; role: string }[];
  /** Same household as the one it would replace. */
  sameHousehold: boolean;
  /** Made by an older Wyvern Money (restores; newer columns get their defaults). */
  olderVersion: boolean;
  /** Saved keys and sign-ins its server couldn't read: they need entering again after a restore. */
  unreadable: string[];
}

interface DecodedBackup {
  manifest: Manifest;
  chunks: { table: string; text: string }[];
  secrets: BackupSecret[];
}

async function decodeBackup(file: Buffer, passphrase: string): Promise<DecodedBackup> {
  const { plaintext } = await openBackup(file, passphrase);
  const text = plaintext.toString("utf8");
  const lines = text.split("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(lines[0]);
  } catch {
    throw new BackupFormatError("The backup’s contents are damaged.");
  }
  const manifest = manifestSchema.safeParse(parsed);
  if (!manifest.success) throw new BackupFormatError("This backup was made by a newer or unknown version of Wyvern Money.");

  const declared = new Set(manifest.data.tables.map((t) => t.name));
  const chunks: DecodedBackup["chunks"] = [];
  let secrets: BackupSecret[] | null = null;
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    const table = tab > 0 ? line.slice(0, tab) : "";
    if (table === SECRETS_LINE && !secrets) {
      secrets = parseSecrets(line.slice(tab + 1));
      continue;
    }
    if (!TABLE_ORDER.has(table) || !declared.has(table)) throw new BackupFormatError("The backup’s contents are damaged.");
    chunks.push({ table, text: line.slice(tab + 1) });
  }
  // Insert in dependency order whatever order the file lists them in (sort is stable).
  chunks.sort((a, b) => TABLE_ORDER.get(a.table)! - TABLE_ORDER.get(b.table)!);
  if (!secrets || secrets.length !== manifest.data.secrets) throw new BackupFormatError("The backup’s contents are damaged.");
  // Read identifiers only. The original JSON text is still used for exact numeric values on restore.
  checkBackupOwnership(manifest.data, chunks);
  return { manifest: manifest.data, chunks, secrets };
}

/** Exported for tests. */
export function checkBackupOwnership(manifest: Pick<Manifest, "tables" | "household">, chunks: DecodedBackup["chunks"]) {
  const fail = () => new BackupFormatError("The backup has inconsistent ownership or row counts.");
  const declared = new Map(manifest.tables.map((t) => [t.name, t]));
  if (declared.size !== manifest.tables.length || declared.get("households")?.rows !== 1) throw fail();
  const counts = new Map<string, number>();
  const parentIds = new Map(["accounts", "users", "transactions", "goals"].map((name) => [name, new Set<string>()] as const));
  const indirect: Record<string, [string, string]> = {
    notification_preferences: ["users", "user_id"],
    transaction_splits: ["transactions", "transaction_id"],
    goal_accounts: ["goals", "goal_id"],
  };
  let owners = 0;
  for (const chunk of chunks) {
    const spec = TABLES.find((t) => t.name === chunk.table);
    const table = declared.get(chunk.table);
    if (!table || !spec) throw fail();
    let values: unknown;
    try { values = JSON.parse(chunk.text); } catch { throw fail(); }
    if (!Array.isArray(values)) throw fail();
    counts.set(table.name, (counts.get(table.name) ?? 0) + values.length);
    for (const row of values) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw fail();
      const fields: Record<string, unknown> = row;
      if (table.name === "households" || spec.where === HH) {
        const field = table.name === "households" ? "id" : "household_id";
        if (!table.columns.includes(field) || fields[field] !== manifest.household.id) throw fail();
      } else {
        const via = spec.where === VIA_ACCOUNT ? ["accounts", "account_id"] : indirect[table.name];
        if (!via || !table.columns.includes(via[1]) || !parentIds.get(via[0])?.has(str(fields[via[1]]))) throw fail();
      }
      if (parentIds.has(table.name)) {
        const id = str(fields.id);
        if (!id || !table.columns.includes("id")) throw fail();
        parentIds.get(table.name)!.add(id);
      }
      if (table.name === "account_members" && !parentIds.get("users")!.has(str(fields.user_id))) throw fail();
      if (table.name === "users") {
        // Without a role column every restored user would take the default; a deactivated owner manages nothing.
        if (!table.columns.includes("role")) throw fail();
        if (fields.role === "owner" && fields.is_active !== false) owners++;
      }
      if (table.name === "goal_accounts" && !parentIds.get("accounts")!.has(str(fields.account_id))) throw fail();
    }
  }
  for (const t of declared.values()) {
    if (!TABLE_ORDER.has(t.name) || (counts.get(t.name) ?? 0) !== t.rows) throw fail();
  }
  // A household has one active owner: none would leave it unmanageable, two would give a backup's author a say.
  if (owners !== 1) throw fail();
}

/**
 * References kept inside JSON rather than in a column (so no foreign key sees them): a rule's accounts and
 * categories, an import's accounts, confirmed alert rows and their categories. None may name a row of another
 * household on this server. One that names nothing is left alone: an account deleted since, or an alert row
 * deleted after its import was undone, leaves its id behind, and it matches nothing.
 */
const JSON_REFERENCES: { table: string; column: string; path: string; parent: string }[] = [
  { table: "rules", column: "conditions", path: "$.accountIds[*]", parent: "accounts" },
  { table: "rules", column: "actions", path: "$.setCategoryId", parent: "categories" },
  { table: "rules", column: "actions", path: "$.split.parts[*].categoryId", parent: "categories" },
  { table: "rules", column: "actions", path: "$.split.restCategoryId", parent: "categories" },
  { table: "import_batches", column: "details", path: "$.accountIds[*]", parent: "accounts" },
  { table: "import_batches", column: "details", path: "$.statement.accountId", parent: "accounts" },
  { table: "import_batches", column: "details", path: "$.confirmed[*].id", parent: "transactions" },
  { table: "import_batches", column: "details", path: "$.confirmed[*].categoryId", parent: "categories" },
];

/** Exported for tests. */
export async function checkJsonReferencesStayInside(tx: Tx, target: string) {
  for (const r of JSON_REFERENCES) {
    const [row] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n
      from ${sql.identifier(r.table)} c, jsonb_path_query(c.${sql.identifier(r.column)}, ${r.path}::jsonpath) as ref(v)
      where c.household_id = ${target}::uuid and jsonb_typeof(ref.v) <> 'null'
        and exists (select 1 from ${sql.identifier(r.parent)} p where p.id::text = (ref.v #>> '{}') and p.household_id <> ${target}::uuid)`);
    if (row && row.n > 0) {
      throw new BackupFormatError(`The backup refers to data outside its household (${r.table}). Nothing was changed.`);
    }
  }
}

/**
 * After a restore's rows are in (same transaction): every reference a restored row makes to another
 * household table (a category, a user, an account, a transaction...) must land on a row of the
 * restored household. The foreign keys alone would accept a crafted backup pointing at another
 * household's rows on this server. Every referenced table other than households has household_id.
 */
async function checkReferencesStayInside(tx: Tx, target: string, chunks: DecodedBackup["chunks"]) {
  const fks = await tx.execute<{ child: string; col: string; parent: string; pcol: string }>(sql`
    select ch.relname as child, a.attname as col, p.relname as parent, pa.attname as pcol
    from pg_constraint c
    join pg_class ch on ch.oid = c.conrelid
    join pg_class p on p.oid = c.confrelid
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1`);
  const byChild = new Map<string, { col: string; parent: string; pcol: string }[]>();
  for (const f of fks) {
    if (f.parent !== "households" && !TABLE_ORDER.has(f.parent)) continue;
    byChild.set(f.child, [...(byChild.get(f.child) ?? []), f]);
  }
  for (const chunk of chunks) {
    const refs = byChild.get(chunk.table);
    if (!refs?.length) continue;
    const outside = refs.map((f) => {
      const col = sql`s.${sql.identifier(f.col)}`;
      const owned = f.parent === "households" ? sql`p.id = ${target}::uuid` : sql`p.household_id = ${target}::uuid`;
      return sql`(${col} is not null and not exists (
        select 1 from ${sql.identifier(f.parent)} p where p.${sql.identifier(f.pcol)} = ${col} and ${owned}))`;
    });
    const [row] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from jsonb_populate_recordset(null::${sql.identifier(chunk.table)}, ${chunk.text}::jsonb) s
      where ${sql.join(outside, sql` or `)}`);
    if (row && row.n > 0) {
      throw new BackupFormatError(`The backup refers to data outside its household (${chunk.table}). Nothing was changed.`);
    }
  }
}
function parseSecrets(text: string): BackupSecret[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupFormatError("The backup’s contents are damaged.");
  }
  const list = secretsSchema.safeParse(parsed);
  // Only the known table/column pairs: identifiers are never taken from the file.
  if (!list.success || !list.data.every((s) => SECRETS.some((x) => x.table === s.table && x.column === s.column))) {
    throw new BackupFormatError("The backup’s contents are damaged.");
  }
  return list.data;
}

async function checkVersion(manifest: Manifest) {
  const current = await appliedMigrations();
  if (manifest.migrations !== null && current !== null && manifest.migrations > current) {
    throw new BackupFormatError("This backup was made by a newer version of Wyvern Money. Update this server first, then restore.");
  }
  return { olderVersion: manifest.migrations !== null && current !== null && manifest.migrations < current };
}

function summarize(auth: AuthContext, manifest: Manifest, olderVersion: boolean): BackupSummary {
  return {
    householdName: manifest.household.name,
    createdAt: manifest.createdAt,
    createdBy: manifest.createdBy.name,
    members: manifest.members,
    sameHousehold: manifest.household.id === auth.user.householdId,
    olderVersion,
    unreadable: unreadableSettings(manifest.unreadable),
  };
}

/**
 * Proves a freshly written backup restores: it opens with the passphrase, its manifest parses and
 * every table holds the rows the manifest promises. Throws BackupFormatError otherwise.
 */
export async function verifyHouseholdBackup(file: Buffer, passphrase: string): Promise<{ tables: number; rows: number }> {
  const { manifest, chunks } = await decodeBackup(file, passphrase);
  const counted = new Map<string, number>();
  for (const c of chunks) {
    let rows: unknown;
    try {
      rows = JSON.parse(c.text);
    } catch {
      throw new BackupFormatError("The backup’s contents are damaged.");
    }
    if (!Array.isArray(rows)) throw new BackupFormatError("The backup’s contents are damaged.");
    counted.set(c.table, (counted.get(c.table) ?? 0) + rows.length);
  }
  let total = 0;
  for (const t of manifest.tables) {
    if ((counted.get(t.name) ?? 0) !== t.rows) throw new BackupFormatError(`The backup is incomplete (${t.name}).`);
    total += t.rows;
  }
  return { tables: manifest.tables.length, rows: total };
}

/** Decrypts and checks a backup without changing anything. */
export async function inspectHouseholdBackup(auth: AuthContext, file: Buffer, passphrase: string): Promise<BackupSummary> {
  const { manifest } = await decodeBackup(file, passphrase);
  const { olderVersion } = await checkVersion(manifest);
  return summarize(auth, manifest, olderVersion);
}

/**
 * Replaces the caller's household with the backup's, in one transaction: any failure leaves the
 * current data untouched. Every session of the household ends (its users are re-created). Rows get a new `version` on the way
 * (linking transfers and adding split parts count as edits): it only tells an open dialog that its row changed, so it isn't kept.
 */
export async function restoreHouseholdBackup(auth: AuthContext, file: Buffer, passphrase: string): Promise<BackupSummary> {
  const { manifest, chunks, secrets } = await decodeBackup(file, passphrase);
  const { olderVersion } = await checkVersion(manifest);
  const target = manifest.household.id;
  const backupCols = new Map(manifest.tables.map((t) => [t.name, new Set(t.columns)]));
  const expected = new Map(manifest.tables.map((t) => [t.name, t.rows]));
  const spec = new Map(TABLES.map((t) => [t.name, t]));

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${RESTORE_LOCK})`);
    if (target !== auth.user.householdId) {
      const clash = await tx.select({ id: households.id }).from(households).where(eq(households.id, target));
      if (clash.length) throw new BackupFormatError("Another household on this server already uses this backup’s ID.");
    }

    const colRows = await tx.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' order by table_name, ordinal_position`);
    const currentCols = new Map<string, string[]>();
    for (const r of colRows) currentCols.set(r.table_name, [...(currentCols.get(r.table_name) ?? []), r.column_name]);

    // Locked statements go with the household being replaced, and the restored rows aren't new changes.
    await allowLockedChanges(tx);
    await quietHistory(tx);
    // accounts.created_by_user_id is ON DELETE RESTRICT: accounts go before their creators.
    await tx.execute(sql`delete from accounts where household_id = ${auth.user.householdId}`);
    await tx.execute(sql`delete from households where id = ${auth.user.householdId}`);

    const inserted = new Map<string, number>();
    const fixups: { table: string; column: string; text: string }[] = [];
    for (const chunk of chunks) {
      const t = spec.get(chunk.table)!;
      const have = backupCols.get(chunk.table)!;
      // Columns this database has and the backup carries; anything newer keeps its default.
      const cols = (currentCols.get(chunk.table) ?? []).filter((c) => have.has(c));
      const now = cols.filter((c) => !t.deferred?.includes(c));
      const list = sql.join(
        now.map((c) => sql.identifier(c)),
        sql`, `,
      );
      const res = await tx.execute(sql`
        insert into ${sql.identifier(chunk.table)} (${list})
        select ${list} from jsonb_populate_recordset(null::${sql.identifier(chunk.table)}, ${chunk.text}::jsonb)`);
      inserted.set(chunk.table, (inserted.get(chunk.table) ?? 0) + Number(res.count ?? 0));
      for (const c of t.deferred ?? []) if (cols.includes(c)) fixups.push({ table: chunk.table, column: c, text: chunk.text });
    }
    for (const f of fixups) {
      const col = sql.identifier(f.column);
      await tx.execute(sql`
        update ${sql.identifier(f.table)} t set ${col} = s.${col}
        from jsonb_populate_recordset(null::${sql.identifier(f.table)}, ${f.text}::jsonb) s
        where t.id = s.id and s.${col} is not null`);
    }
    for (const [table, rows] of expected) {
      if ((inserted.get(table) ?? 0) !== rows) throw new BackupFormatError(`The backup is incomplete (${table}). Nothing was changed.`);
    }
    await checkReferencesStayInside(tx, target, chunks);
    await checkJsonReferencesStayInside(tx, target);
    // The same owner rule as the file check, on the rows as they now stand.
    const [owner] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from users where household_id = ${target}::uuid and role = 'owner' and is_active`,
    );
    if (owner?.n !== 1) throw new BackupFormatError("The backup has inconsistent ownership or row counts.");

    // Re-encrypt the carried secrets with this server's key (the rows hold the old server's ciphertext).
    for (const s of secrets) {
      const spec = SECRETS.find((x) => x.table === s.table && x.column === s.column)!;
      const t = sql.identifier(spec.table);
      const k = sql.identifier(spec.key);
      const [row] = await tx.execute<{ r: string }>(
        sql`select to_jsonb(x)::text as r from ${t} x where x.${k}::text = ${s.key} and x.household_id = ${target}`,
      );
      if (!row) throw new BackupFormatError(`The backup is incomplete (${spec.table}). Nothing was changed.`);
      const sealed = encryptString(s.value, spec.aad(JSON.parse(row.r) as Record<string, unknown>));
      await tx.execute(
        sql`update ${t} set ${sql.identifier(spec.column)} = ${sealed} where ${k}::text = ${s.key} and household_id = ${target}`,
      );
    }
    // Last: one of them takes away a value that was just re-encrypted.
    await upgradeRestoredRows(tx, target, manifest.migrations);
    await renameAccentedMerchants(tx, target);
  });

  const summary = summarize(auth, manifest, olderVersion);
  const restored = await db.select({ id: users.id }).from(users).where(eq(users.householdId, target));
  await notify({
    householdId: target,
    userIds: restored.map((u) => u.id),
    type: "security",
    severity: "warning",
    title: "Household restored from a backup",
    body: `${auth.user.displayName} restored the backup made ${manifest.createdAt.slice(0, 10)} by ${manifest.createdBy.name}. Everyone was signed out; changes made after that backup are gone.${summary.unreadable.length ? ` These couldn't be read when it was made and need entering again: ${summary.unreadable.join(", ")}.` : ""}`,
    url: "/settings/data",
  }).catch((err) => console.error("[backup] restore notification failed", loggableError(err)));

  return summary;
}
