/**
 * The app's first name was Dragon Money. These old names are part of data already written, so they stay as they
 * are: change one and that data can't be read any more. Plain module. (The short prefix `dm` in cookies, AI access tokens and the
 * database's triggers comes from the same name.)
 */

/** Goes into the key made from an APP_ENCRYPTION_KEY passphrase: every stored bank token, key and 2FA secret depends on it. */
export const KEY_SALT = "dragon-money";

/** A household backup's first bytes and its manifest's format: the same in every file, so older and newer versions open each other's. */
export const BACKUP_MAGIC = "DMBACKUP";
export const BACKUP_FORMAT = "dragon-money-backup";

/** The extension backups had then: still listed, pruned and restored. */
export const OLD_BACKUP_EXTENSION = ".dmbackup";
