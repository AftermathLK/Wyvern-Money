/** Backup limits shared by the server and the Settings UI (plain module, no server imports). */
export const BACKUP_EXTENSION = ".wmbackup";
export const BACKUP_PASSPHRASE_MIN = 12;
/** A downloaded backup's list of saved keys and sign-ins this server couldn't read (JSON, URI-encoded; absent: none). */
export const UNREADABLE_HEADER = "X-Backup-Unreadable";
/** Largest backup file accepted for restore. */
export const MAX_BACKUP_BYTES = 256 * 1024 * 1024;
