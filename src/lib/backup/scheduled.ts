/**
 * Scheduled household backups: the same encrypted file as Settings → Data & backup's download,
 * written nightly to BACKUP_DIR (a folder mapped from the host), checked by reopening it, then
 * older files pruned (see retention.ts). Cron-safe: runs from the scheduler, so no `server-only`.
 *
 * Per-household settings live in `system_settings` under `backup_schedule:<householdId>`, not in a
 * household table: they belong to this server's backup folder, and the stored passphrase (encrypted
 * with APP_ENCRYPTION_KEY) never goes into a backup file. Turning backups off deletes it.
 */
import { mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, eq, like, sql } from "drizzle-orm";
import { systemAuthFor, type SessionUser } from "@/lib/auth/access";
import { decryptString, encryptString } from "@/lib/crypto";
import { db } from "@/lib/db";
import { households, systemSettings, users } from "@/lib/db/schema";
import { backupDir, backupKeep } from "@/lib/env";
import { notify } from "@/lib/notify/engine";
import { folderStatus, type FolderStatus } from "@/lib/storage/folder";
import { buildHouseholdBackup, verifyHouseholdBackup } from "./household";
import { backupFileName, backupsToPrune, parseBackupFileName, type BackupFileRef } from "./retention";
import { loggableError } from "@/lib/log-error";

const KEY_PREFIX = "backup_schedule:";
const keyFor = (householdId: string) => `${KEY_PREFIX}${householdId}`;
const passphraseAad = (householdId: string) => `backup-schedule-passphrase:${householdId}`;
const PARTIAL_SUFFIX = ".partial";

export class ScheduledBackupError extends Error {}

export interface BackupRun {
  at: string;
  trigger: "scheduled" | "manual";
  ok: boolean;
  durationMs: number;
  fileName: string | null;
  bytes: number | null;
  /** Older backups deleted by the retention rule after this one was written. */
  pruned: number;
  error: string | null;
  /** Saved keys and sign-ins that couldn't be read, so the backup holds them as unreadable as they are (absent on older runs). */
  unreadable?: string[];
}

interface StoredSchedule {
  /** `encryptString` ciphertext of the passphrase. */
  passphrase: string;
  /** The owner who turned backups on; runs pause if they stop being the owner. */
  setBy: string;
  setAt: string;
  last: BackupRun | null;
  lastSuccessAt: string | null;
  /** The newest file in which every saved key could be read: kept while newer ones hold some that can't. */
  lastComplete: string | null;
}

export interface BackupScheduleState {
  setBy: string;
  setAt: string;
  last: BackupRun | null;
  lastSuccessAt: string | null;
}

async function readStored(householdId: string): Promise<StoredSchedule | null> {
  const [row] = await db.select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, keyFor(householdId)));
  const v = row?.value as Partial<StoredSchedule> | undefined;
  if (!v || typeof v.passphrase !== "string" || typeof v.setBy !== "string") return null;
  return { passphrase: v.passphrase, setBy: v.setBy, setAt: v.setAt ?? "", last: v.last ?? null, lastSuccessAt: v.lastSuccessAt ?? null, lastComplete: v.lastComplete ?? null };
}

/** Schedule state without the passphrase (null: scheduled backups are off). */
export async function getBackupSchedule(householdId: string): Promise<BackupScheduleState | null> {
  const s = await readStored(householdId);
  return s ? { setBy: s.setBy, setAt: s.setAt, last: s.last, lastSuccessAt: s.lastSuccessAt } : null;
}

/** Turns scheduled backups on, or replaces the passphrase. Run history is kept. */
export async function saveBackupSchedule(householdId: string, userId: string, passphrase: string): Promise<void> {
  const prev = await readStored(householdId);
  const value: StoredSchedule = {
    passphrase: encryptString(passphrase, passphraseAad(householdId)),
    setBy: userId,
    setAt: new Date().toISOString(),
    last: prev?.last ?? null,
    lastSuccessAt: prev?.lastSuccessAt ?? null,
    lastComplete: prev?.lastComplete ?? null,
  };
  await db
    .insert(systemSettings)
    .values({ key: keyFor(householdId), value })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedAt: new Date() } });
}

/** Turns scheduled backups off and forgets the passphrase. Files already written stay. */
export async function deleteBackupSchedule(householdId: string): Promise<void> {
  await db.delete(systemSettings).where(eq(systemSettings.key, keyFor(householdId)));
}

async function recordRun(householdId: string, run: BackupRun) {
  const patch: Partial<StoredSchedule> = { last: run, ...(run.ok ? { lastSuccessAt: run.at } : {}), ...(run.ok && !run.unreadable?.length ? { lastComplete: run.fileName } : {}) };
  // Only while the schedule still exists: a run racing "turn off" must not bring it back.
  await db
    .update(systemSettings)
    .set({ value: sql`${systemSettings.value} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() })
    .where(eq(systemSettings.key, keyFor(householdId)));
}

async function scheduleOwner(householdId: string, setBy: string): Promise<SessionUser> {
  const [u] = await db.select().from(users).where(eq(users.id, setBy));
  if (!u || u.householdId !== householdId || !u.isActive || u.role !== "owner") {
    throw new ScheduledBackupError(
      "Scheduled backups are paused: the person who turned them on is no longer the household owner. The owner needs to turn them on again.",
    );
  }
  return {
    id: u.id,
    householdId: u.householdId,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    avatarColor: u.avatarColor,
    totpEnabled: u.totpEnabled,
  };
}

/** Turns file-system errors into something the owner can act on. */
function describe(err: unknown, dir: string): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === "EACCES" || code === "EPERM") {
    return `Wyvern Money can’t write to the backup folder (${dir}). Give the container’s user (uid 1001) write access to the folder it is mapped to.`;
  }
  if (code === "ENOSPC" || code === "EDQUOT") return `The backup folder (${dir}) is full.`;
  if (code === "EROFS") return `The backup folder (${dir}) is mounted read-only.`;
  if (code === "EEXIST" || code === "ENOTDIR") return `The backup folder (${dir}) is a file, not a folder.`;
  if (err instanceof Error) return err.message.slice(0, 500);
  return String(err).slice(0, 500);
}

const g = globalThis as unknown as { __dmBackupRunning?: Set<string> };
const running: Set<string> = (g.__dmBackupRunning ??= new Set());

export function isBackupRunning(householdId: string): boolean {
  return running.has(householdId);
}

/**
 * One backup for one household: build → write `.partial` → reopen and check it from disk → rename →
 * prune. Older files are deleted only after the new one proved it restores. Never throws: the
 * outcome is returned and recorded, and a failure notifies the owner (once a day).
 */
export async function runHouseholdBackup(householdId: string, trigger: BackupRun["trigger"]): Promise<BackupRun> {
  const started = Date.now();
  const run: BackupRun = { at: new Date(started).toISOString(), trigger, ok: false, durationMs: 0, fileName: null, bytes: null, pruned: 0, error: null };
  if (running.has(householdId)) {
    run.error = "A backup is already being made.";
    return run;
  }
  const stored = await readStored(householdId);
  if (!stored) {
    run.error = "Scheduled backups are off.";
    return run;
  }
  running.add(householdId);
  const dir = backupDir();
  let partial: string | null = null;
  try {
    const owner = await scheduleOwner(householdId, stored.setBy);
    let passphrase: string;
    try {
      passphrase = decryptString(stored.passphrase, passphraseAad(householdId));
    } catch {
      throw new ScheduledBackupError(
        "The stored backup passphrase can’t be read with this server’s APP_ENCRYPTION_KEY. Set the passphrase again in Settings → Data & backup.",
      );
    }
    const [household] = await db.select({ timezone: households.timezone }).from(households).where(eq(households.id, householdId));

    await mkdir(dir, { recursive: true });
    const { file, unreadable } = await buildHouseholdBackup(systemAuthFor(owner), passphrase, { notifyMembers: false });
    const name = backupFileName(householdId, new Date());
    partial = path.join(dir, `.${name}${PARTIAL_SUFFIX}`);
    const fh = await open(partial, "wx", 0o644);
    try {
      await fh.writeFile(file);
      await fh.sync();
    } finally {
      await fh.close();
    }
    // Read back what reached the disk: a backup only counts once it provably restores.
    await verifyHouseholdBackup(await readFile(partial), passphrase);
    await rename(partial, path.join(dir, name));
    partial = null;
    run.fileName = name;
    run.bytes = file.length;
    run.unreadable = unreadable;
    run.pruned = await prune(householdId, dir, household?.timezone || "UTC", unreadable.length ? stored.lastComplete : null);
    run.ok = true;
  } catch (err) {
    run.error = describe(err, dir);
    if (!(err instanceof ScheduledBackupError)) console.error(`[backup] ${trigger} backup for ${householdId} failed`, loggableError(err));
  } finally {
    if (partial) await rm(partial, { force: true }).catch(() => undefined);
    running.delete(householdId);
  }
  run.durationMs = Date.now() - started;
  await recordRun(householdId, run).catch((err) => console.error("[backup] could not record the run", loggableError(err)));
  if (!run.ok) await notifyFailure(householdId, run).catch((err) => console.error("[backup] failure notification failed", loggableError(err)));
  else if (run.unreadable?.length) await notifyUnreadable(householdId, run.unreadable).catch((err) => console.error("[backup] notification failed", loggableError(err)));
  return run;
}

const ownersOf = (householdId: string) =>
  db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.householdId, householdId), eq(users.role, "owner")));

/** Told once for the same things: they stay that way until somebody enters them again. */
async function notifyUnreadable(householdId: string, unreadable: string[]) {
  const what = unreadable.join(", ");
  await notify({
    householdId,
    userIds: (await ownersOf(householdId)).map((o) => o.id),
    type: "system",
    severity: "warning",
    title: "Nightly backup: some saved keys can’t be read",
    body: `The backup was made, but this server’s key no longer opens ${what}. Enter them again: until then neither this server nor a restored backup can use them.`,
    url: "/settings/data#backup",
    dedupeKey: `backup-unreadable:${householdId}:${what}`,
  });
}

async function notifyFailure(householdId: string, run: BackupRun) {
  const owners = await ownersOf(householdId);
  const stored = await readStored(householdId);
  const lastGood = stored?.lastSuccessAt ? ` The last good backup was made ${stored.lastSuccessAt.slice(0, 10)}.` : " No backup has been made yet.";
  await notify({
    householdId,
    userIds: owners.map((o) => o.id),
    type: "system",
    severity: "warning",
    title: "Household backup failed",
    body: `${run.error ?? "Unknown error."}${lastGood}`,
    url: "/settings/data#backup",
    dedupeKey: `backup-failed:${householdId}:${run.at.slice(0, 10)}`,
  });
}

/** `keepToo`: a file the retention rule may not take. */
async function prune(householdId: string, dir: string, timeZone: string, keepToo: string | null): Promise<number> {
  const names = await readdir(dir);
  const files: BackupFileRef[] = [];
  for (const name of names) {
    const at = parseBackupFileName(name, householdId);
    if (at) files.push({ name, at });
  }
  let removed = 0;
  for (const name of backupsToPrune(files, backupKeep(), timeZone)) {
    if (name === keepToo) continue;
    await rm(path.join(dir, name), { force: true });
    removed++;
  }
  // Leftovers of a run that died mid-write (container stopped), once they are a day old.
  for (const name of names) {
    if (!name.startsWith(".") || !name.endsWith(PARTIAL_SUFFIX)) continue;
    if (!parseBackupFileName(name.slice(1, -PARTIAL_SUFFIX.length), householdId)) continue;
    const s = await stat(path.join(dir, name)).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 24 * 60 * 60 * 1000) await rm(path.join(dir, name), { force: true });
  }
  return removed;
}

/** Cron entry point: one backup per household that has scheduled backups on. */
export async function runScheduledBackups(): Promise<string> {
  const rows = await db.select({ key: systemSettings.key }).from(systemSettings).where(like(systemSettings.key, `${KEY_PREFIX}%`));
  if (!rows.length) return "scheduled backups are off";
  const results: BackupRun[] = [];
  for (const { key } of rows) {
    const householdId = key.slice(KEY_PREFIX.length);
    const [h] = await db.select({ id: households.id }).from(households).where(eq(households.id, householdId));
    if (!h) {
      // The household was replaced by a restore from another household: its schedule went with it.
      await db.delete(systemSettings).where(eq(systemSettings.key, key));
      continue;
    }
    results.push(await runHouseholdBackup(householdId, "scheduled"));
  }
  const failed = results.filter((r) => !r.ok);
  const written = results.length - failed.length;
  const pruned = results.reduce((n, r) => n + r.pruned, 0);
  const summary = `${written}/${results.length} backup(s) written${pruned ? `, ${pruned} old one(s) removed` : ""}`;
  if (failed.length) throw new Error(`${summary}; ${failed.map((r) => r.error).join("; ")}`);
  return summary;
}

// -------------------------------------------------------------------------------------------------
// Folder and files (Settings → Data & backup)
// -------------------------------------------------------------------------------------------------

export interface BackupFileInfo {
  name: string;
  at: string;
  bytes: number;
}

export async function listBackupFiles(householdId: string): Promise<BackupFileInfo[]> {
  const dir = backupDir();
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: BackupFileInfo[] = [];
  for (const name of names) {
    const at = parseBackupFileName(name, householdId);
    if (!at) continue;
    const s = await stat(path.join(dir, name)).catch(() => null);
    if (s?.isFile()) out.push({ name, at: at.toISOString(), bytes: s.size });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** Absolute path and size of one of the household's backups, or null when it isn't one. */
export async function backupFilePath(householdId: string, name: string): Promise<{ path: string; bytes: number } | null> {
  if (!parseBackupFileName(name, householdId)) return null; // also rules out separators and `..`
  const full = path.join(backupDir(), name);
  const s = await stat(full).catch(() => null);
  return s?.isFile() ? { path: full, bytes: s.size } : null;
}

export type BackupFolderStatus = FolderStatus;

export function backupFolderStatus(): Promise<BackupFolderStatus> {
  return folderStatus(backupDir());
}
