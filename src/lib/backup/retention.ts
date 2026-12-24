/**
 * Scheduled backup file names and retention. Plain module (no server imports): pure and unit-testable.
 *
 * File name: `wyvern-money-backup-<YYYY-MM-DD>T<HHMMSS>Z-<household id, first 8 hex>.wmbackup`, in UTC
 * so names never repeat or go out of order across daylight-saving changes. The household part keeps
 * one household's files apart from another's in a shared folder; nothing else in the folder is touched.
 */
import { BACKUP_EXTENSION } from "./constants";

/** Older files carry the app's first name (`legacy-names.ts`). */
const NAME_RE = /^(?:wyvern|dragon)-money-backup-(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z-([0-9a-f]{8})\.(?:wm|dm)backup$/;

export interface BackupFileRef {
  name: string;
  at: Date;
}

export const householdTag = (householdId: string) => householdId.replace(/-/g, "").slice(0, 8).toLowerCase();

export function backupFileName(householdId: string, at: Date): string {
  const iso = at.toISOString(); // 2026-12-05T08:41:00.000Z
  const stamp = `${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return `wyvern-money-backup-${stamp}-${householdTag(householdId)}${BACKUP_EXTENSION}`;
}

/** The time a scheduled backup was made, or null when the name isn't one of this household's backups. */
export function parseBackupFileName(name: string, householdId: string): Date | null {
  const m = NAME_RE.exec(name);
  if (!m || m[7] !== householdTag(householdId)) return null;
  const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}` ? null : at;
}

/** Calendar day of `at` in `timeZone` (YYYY-MM-DD). */
export function localDay(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** Monday of the week containing `day` (YYYY-MM-DD): the week's key. */
export function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * Which backups to delete: keep the newest backup of each of the `daily` most recent days that have
 * one, and of each of the `weekly` most recent weeks, in the household's time zone. The newest file
 * is always kept, whatever the clock says.
 */
export function backupsToPrune(files: BackupFileRef[], keep: { daily: number; weekly: number }, timeZone: string): string[] {
  const newestFirst = [...files].sort((a, b) => b.at.getTime() - a.at.getTime() || b.name.localeCompare(a.name));
  const kept = new Set<string>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  if (newestFirst[0]) kept.add(newestFirst[0].name);
  for (const f of newestFirst) {
    const day = localDay(f.at, timeZone);
    if (!days.has(day) && days.size < keep.daily) {
      days.add(day);
      kept.add(f.name);
    }
    const week = weekOf(day);
    if (!weeks.has(week) && weeks.size < keep.weekly) {
      weeks.add(week);
      kept.add(f.name);
    }
  }
  return newestFirst.filter((f) => !kept.has(f.name)).map((f) => f.name);
}
