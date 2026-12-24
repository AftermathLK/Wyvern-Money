import { z } from "zod";

/**
 * Edits planned on a transaction that changed meanwhile are refused (plain module, browser + server).
 * `transactions.version` goes up with every change, split parts included (database triggers, migrations 0032
 * and 0033); an edit dialog sends the version it showed, and the action compares it with the row it locked.
 */
export const CHANGED_MEANWHILE =
  "This transaction changed since you opened it (a sync, an import or another person). Close it, open it again and check before saving.";

/** The same for notes and tags, which are compared by what they say: a sync changing the rest of the row doesn't matter to them. */
export const NOTES_CHANGED = "Somebody changed these notes or tags since you opened them. Copy what you typed, open them again and add it.";

/** The version an edit dialog showed: optional, so a page loaded before versions existed still saves. */
export const shownVersionSchema = z.number().int().positive().nullable().optional();

/**
 * The version an edit form sends: the row's newest while the row still says all the form began with (a receipt added meanwhile
 * matters to no amount), else the one it began with, which the save refuses. The page behind an open form reads the rows again
 * whenever something is saved, a new category made in the form included, so the newest alone would pass for what was shown.
 */
export function versionShown<T extends { version: number }>(began: T, latest: T, says: (row: T) => unknown): number {
  return JSON.stringify(says(began)) === JSON.stringify(says(latest)) ? latest.version : began.version;
}

/**
 * Whether the row locked for the change is still the one the change was planned on: the version the
 * server read before locking, and the one the person saw (when the dialog sent it).
 */
export function sameVersion(locked: number, read: number, shown?: number | null): boolean {
  return locked === read && (shown == null || shown === read);
}
