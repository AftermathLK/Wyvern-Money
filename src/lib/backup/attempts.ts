import "server-only";

/**
 * Failed password/passphrase attempts on the backup endpoints, per user. In-process: there is one
 * app container by design. Shared by export and restore so neither can be used to guess for the other.
 */
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 8;

const g = globalThis as unknown as { __dmBackupFailures?: Map<string, number[]> };
const failures: Map<string, number[]> = (g.__dmBackupFailures ??= new Map());

function recent(userId: string): number[] {
  const now = Date.now();
  const list = (failures.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  failures.set(userId, list);
  return list;
}

export function tooManyBackupFailures(userId: string): boolean {
  return recent(userId).length >= MAX_FAILURES;
}

export function noteBackupFailure(userId: string): void {
  recent(userId).push(Date.now());
}

export const TOO_MANY_BACKUP_FAILURES = "Too many failed attempts. Wait 15 minutes and try again.";
