# Backups and restore

Backups hold the **whole household**: every member's data, including personal accounts. Only the **owner** can
make, download or restore one, and the file is protected by a **passphrase** the owner chooses. Keep that
passphrase somewhere other than the backup file.

Back up these places: **Settings → Data & backup**.

## Make a backup

1. Press **Download backup**. Enter your password (and your current 2FA code, if 2FA is on) and a backup
   passphrase (at least 12 characters).
2. A `.wmbackup` file downloads. It's encrypted and compressed. (Files from before the app's new name end in `.dmbackup` and
   work the same.)

Members are notified each time a backup is made or restored.

## Nightly backups (recommended)

The owner can turn on **Nightly backups** on the same page.

1. Enter your password (and your 2FA code, if 2FA is on) and a passphrase. The app keeps the passphrase encrypted on the server so nightly
   backups can run without you.
2. The app writes one backup each night (default 03:41) to the backup folder the server is set up with.
   Each file is written, read back and fully checked before it's kept.
3. Old files are thinned out: the newest backup of each of the last **14 days**, and of each of the last **8 weeks**.
4. The card shows the folder, the next and last run, free space, and any warning (for example a folder that
   isn't writable). Saved files can be downloaded from the same card.

If the owner is no longer the active owner, nightly backups pause. Members are told when they're turned on, off
or changed. Failures notify the owner, once a day at most.

Nightly backups **stop being useful if they live only on the same server**. Copy the backup folder off the
machine now and then (see [Running on Unraid](running-on-unraid.md#backups)).

## Restore

**Restore** replaces the whole household with the backup's contents. Be sure first.

1. Choose the `.wmbackup` (or older `.dmbackup`) file and press **Check backup**. The app reads it with the passphrase and shows what it
   contains, without changing anything.
2. Enter your password (and your 2FA code, if 2FA is on) and type `RESTORE` to confirm.
3. The restore runs in a single step. Everyone is signed out, and each member sees a restore notice at sign-in.

A restore never turns nightly backups on or off, and it doesn't restore sessions, pending invites, push
devices or server settings. People sign in again and turn push on again after a restore.

A backup made under one server's encryption key restores on another server: secrets such as bank logins are
re-encrypted with the new server's key.

A backup made by an older version restores on a newer one, and what updates changed in stored data since is done to it as well.

If a saved key can't be opened by the server that makes the backup (its `APP_ENCRYPTION_KEY` was changed after the key was
saved), the backup still holds everything else, and says what is affected: when you download it, on the nightly backups card,
and when you check the file before a restore. Enter those again in the app, then make a new backup. Until then the newest
nightly file without the problem is kept.

## Receipts

Backups list each receipt on a transaction, and each photo and cost receipt of a collection item, but don't contain the
files, which stay in the server's receipts folder. Collection prices aren't in a backup either: they're the same for
everyone and are fetched again. Restoring on the same server finds them again. When moving to a new server, copy that folder across as
well. See [Receipts](receipts.md#backups).

## Export my data

Any member can press **Export my data** on the same page. It downloads a readable JSON file of **only what that
person can see**: their accounts, shared accounts, their categories and memory. It is not a backup and can't be
restored.

## Tips

- Make a backup before importing a large file or before a big change, and once a month regardless.
- Store the passphrase in a password manager, separate from the file.
- Test a restore on another server or database once; a backup you've never restored is only a guess.

---

## Under the hood

- Format and keys: `src/lib/backup/format.ts` (scrypt key from the passphrase alone, AES-256-GCM, gzip).
  `src/lib/backup/household.ts` exports exact `jsonb` text per table in `TABLES` (parents first) and re-encrypts
  secrets listed in `SECRETS` on restore. A new household table belongs in `TABLES`; a new encrypted column in `SECRETS`.
- Nightly: `src/lib/backup/scheduled.ts` (`BACKUP_CRON`, default `41 3 * * *`; `BACKUP_DIR`, `/backups` in the image).
  Files are `.partial`, then verified with `verifyHouseholdBackup`, then renamed. Retention:
  `src/lib/backup/retention.ts` (`BACKUP_KEEP_DAILY` 14, `BACKUP_KEEP_WEEKLY` 8; only its own file names).
- Schedule passphrase: `system_settings` key `backup_schedule:<householdId>`, AES-GCM with AAD
  `backup-schedule-passphrase:<householdId>`. Not a household table, so it never travels inside a backup.
- Receipts: `transaction_receipts` rows travel in the backup, the files in `RECEIPTS_DIR` don't. A restore that
  drops rows leaves their files for the 30-day sweep (`sweepReceiptFiles`).
- Passkeys travel in the backup (public keys only: the private keys never leave the devices), so a restore on the
  same address keeps them working. On another address they don't sign in; add new ones there.
- AI access tokens don't travel in the backup (like sessions), and a restore revokes them: make new ones after it.
  "Export my data" lists yours by name and dates.
- Locked statements (`reconciliations`) and change history (`transaction_changes`) travel in the backup. A restore turns
  the lock guard off and records no history of its own (`allowLockedChanges`, `quietHistory` in `src/lib/db/actor.ts`),
  so history comes back exactly as it was.
- Download route: `/api/backup/files/[name]` (owner only). Export: `src/lib/data/export.ts`, `/api/export/me`.
