# Wyvern Money on Unraid

Two containers: `wyvern-money` (the app, port 3000) and `wyvern-money-db` (PostgreSQL 16). The app's image is downloaded
ready-made from GitHub (`ghcr.io/aftermathlk/wyvern-money`). You can also [build it on the server](#building-the-image-yourself) from this
repository's code.

There are two ways to run them. Pick one:

| | **A. Built-in Docker tab** (no plugin) | **B. Compose Manager Plus** plugin |
| --- | --- | --- |
| Files | `templates/my-wyvern-money-db.xml`, `templates/my-wyvern-money.xml` | `docker-compose.yml`, `.env.example` |
| Setup | two commands in the terminal, then two **Add Container** forms | paste two files, click **Pull/Build & Up** |
| Updating | **Check for Updates**, then **apply update** on `wyvern-money` | **Update Stack** |
| Start order | Docker-tab autostart order + the app retries the DB for ~1 minute | `depends_on` waits for a healthy DB |

Unraid's built-in Docker manager can't read a `docker-compose.yml`. It works from per-container templates,
and stock Unraid has no `docker compose` command (the compose plugins install it). Route A is the same
stack expressed as two templates.

## Before either route

**Generate the two secrets**, in the Unraid terminal (`>_` in the header):

```sh
openssl rand -base64 32   # APP_ENCRYPTION_KEY  -> also save it in your password manager
openssl rand -hex 24      # POSTGRES_PASSWORD
```

**Check port 3000 is free.** Look at the Docker tab's port column. If it is taken, use another host port and
put the same port in `APP_URL`.

---

## Route A: built-in Docker tab (no plugin)

### A1. Keep custom networks across reboots (one time)

**Settings → Docker**, switch on **Advanced View** (top right), set **Enable Docker: No** → Apply. Then set
**Preserve user defined networks: Yes**, set **Enable Docker: Yes** → Apply.

Without this, Unraid deletes the network created below whenever Docker restarts, and both containers fail
to start.

### A2. Create the network, install the templates

```sh
docker network create wyvern-money
get=https://raw.githubusercontent.com/AftermathLK/Wyvern-Money/main/deploy/unraid/templates
wget -nc -P /boot/config/plugins/dockerMan/templates-user $get/my-wyvern-money-db.xml $get/my-wyvern-money.xml
```

`wget -nc` never overwrites: once you click Apply, Unraid saves your filled-in values in those files.

### A3. Create the database container

**Docker → Add Container → Template:** pick **wyvern-money-db** under *User templates*.

- Check **Network Type** shows `wyvern-money` (Custom).
- Fill in **POSTGRES_PASSWORD**.
- Click **Apply**.

### A4. Create the app container

**Docker → Add Container → Template: wyvern-money.**

- Check **Network Type** shows `wyvern-money` (Custom).
- **APP_URL:** `http://<unraid-ip>:3000`.
- **APP_ENCRYPTION_KEY:** the key generated earlier.
- **DATABASE_URL:** replace the word `POSTGRES_PASSWORD` with the database password.
- **SEED_DEMO_ON_EMPTY:** `true` if you want to try it with the demo household first.
- **Backups:** the host folder for nightly backups. Create it first so the app can write to it (see
  [Backups](#backups)).
- **Receipts:** the host folder for photos and PDFs attached to transactions. Create it first (see
  [Receipts](#receipts)).
- **Icon URL** (Advanced View, optional): `http://<unraid-ip>:3000/icons/icon-512.png`. The app serves its
  own icon; Unraid downloads it once the container answers and keeps a copy named `wyvern-money-icon.png`.
  When the icon changes, delete that copy so Unraid fetches it again:
  `find /var/lib/docker/unraid/images /usr/local/emhttp/state/plugins/dynamix.docker.manager/images /boot/config/plugins/dockerMan/images -name wyvern-money-icon.png -delete 2>/dev/null`.
- Click **Apply**. Unraid downloads the image and starts the app.

### A5. Autostart

Turn **autostart** on for both. Drag `wyvern-money-db` **above** `wyvern-money` on the Docker tab so it starts
first.

The app also retries the database for about a minute on start, and `--restart=on-failure:10` restarts it if
the database was still slow.

### A6. Updating

What's new, and whether it changes the database: the [releases page](https://github.com/AftermathLK/Wyvern-Money/releases).

1. Take a database dump first ([how](#other-safeguards)).
2. On the Docker tab, click **Check for Updates**, then **apply update** beside `wyvern-money`. The app brings its database up to date when it starts.

To stay on one version, or to go back to it, click the `wyvern-money` icon → **Edit** and write its number in **Repository** instead of `latest`, such as
`ghcr.io/aftermathlk/wyvern-money:0.1.0`, then **Apply**. If you use a plugin that updates containers by itself, leave this one out of it: an update without
a dump has no easy way back.

The [deployment checklist](../../docs/deployment-checklist.md) has the whole routine: what to do before, what to check afterwards, and how to roll back.

### Building the image yourself

From the same code, on the server. It needs about 2.5 GB of free memory for a few minutes.

```sh
SRC=/mnt/user/appdata/wyvern-money/source
git clone https://github.com/AftermathLK/Wyvern-Money.git "$SRC"
sh "$SRC/deploy/unraid/build-image.sh"
```

It ends with `Built wyvern-money:latest.` In the `wyvern-money` container's form, set **Repository** to `wyvern-money:latest`, then **Apply**. Unraid notes that it
can't pull that name from a registry, and uses the image on the server. **Check for Updates** says "not available" for it, as expected.

- **No `git` on your server?** Download the repository as a ZIP on another computer, and copy the unpacked files over SMB to
  `\\<unraid>\appdata\wyvern-money\source`. An update is then the same again.
- **Updating:** `git -C "$SRC" pull`, the build script again, then **Edit → Apply**, which makes the container anew from the new image. Afterwards
  `docker image prune -f` frees the old one. It removes *all* untagged images, which is usually what you want on Unraid.
- **An older version:** name it before building, `git -C "$SRC" checkout v0.1.0` (`git -C "$SRC" checkout main` comes back).
- **Did you change the code yourself, on another computer?** `sh deploy/tree-hash.sh` prints the same fingerprint in two places when they hold the same code.

---

## Route B: Compose Manager Plus

1. Install **Compose Manager Plus** from Apps. The original *Docker Compose Manager* plugin is deprecated in
   its favour.
2. **Docker** tab → **Compose** section → **Add New Stack** → name it `wyvern-money`.
3. **Edit Stack**:
   - compose file: paste [`docker-compose.yml`](docker-compose.yml);
   - **Env** tab: paste [`.env.example`](.env.example);
   - fill in `APP_URL`, `APP_ENCRYPTION_KEY`, `POSTGRES_PASSWORD`;
   - save.
4. Click **Pull/Build & Up**.
5. Turn on the stack's **autostart**.
6. Updates: take a database dump first ([how](#other-safeguards)), then click **Update Stack**. To stay on one version, or to go back to it, write its number
   in the stack's `.env`, such as `WYVERN_VERSION=0.1.0`.

To build the image on the server instead: get the code as in [Building the image yourself](#building-the-image-yourself), take the `#` away from the two
`build` lines in the compose file, set `WYVERN_SRC` in `.env` to the folder with the code (in quotes), and enable **Build on update** once in the stack's
settings. **Update Stack** then builds what is in that folder, so get the new code first (`git -C "$SRC" pull`).

Secrets live in the stack's `.env` on the flash drive, never in the repository.

---

## Check it (both routes)

- Docker tab: `wyvern-money-db` and `wyvern-money` are running and turn **healthy** after about a minute.
- Terminal: `curl -s http://127.0.0.1:3000/api/health` returns JSON with `"status":"ok"`.
- Browser: open `APP_URL`.
  - An empty database opens **/setup** to create the household owner.
  - With demo data, sign in as `alex@demo.wyvern` or `jordan@demo.wyvern`. The password is in
    `src/lib/demo/constants.ts`.
- Logs: `docker logs -f wyvern-money`

Bank providers (Plaid, SimpleFIN, SnapTrade) are set up in the app, under Accounts → Providers. That stores
them encrypted in the database, so they don't need to be container variables.

## HTTPS and access from outside the house

On plain `http://` over the LAN everything works except installing the PWA and Web Push, which need HTTPS.

- **Recommended:** reach it remotely through a VPN (Unraid's built-in WireGuard or Tailscale) instead of
  publishing a finance app on the internet.
- **HTTPS:** add a proxy host in the reverse proxy that serves your other apps (SWAG, Nginx Proxy Manager,
  Traefik).
  - Point it at `http://<unraid-ip>:3000`, so no shared Docker network is needed.
  - Set `APP_URL=https://money.your-domain`, then recreate the app container (A: Edit → Apply; B: Update Stack).
  - Limit that proxy host to LAN/VPN addresses if your proxy supports it.
- If you expose it publicly anyway, turn on 2FA for every member (Settings → Account).

## Backups

### Nightly backups (recommended)

The app can save an encrypted backup of the whole household every night, into a folder on the server.

1. **Create the folder** and let the app write to it. The app runs as uid 1001 inside the container. Prefer a
   share on the array, so the drive that holds the database can't take its backups with it:

   ```sh
   mkdir -p /mnt/user/backups/wyvern-money
   chown 1001:100 /mnt/user/backups/wyvern-money
   ```

2. **Map it** to `/backups` in the container:
   - Route A: the `wyvern-money` template's **Backups** path. On a container created before this setting
     existed: **Edit → Add another Path, Port, Variable, Label or Device**, Config Type **Path**, Container
     Path `/backups`, Host Path the folder above, then **Apply**.
   - Route B: `WYVERN_BACKUPS` in the stack's `.env` (default `/mnt/user/backups/wyvern-money`).
3. **Turn it on** in the app: **Settings → Data & backup → Nightly backups** (owner only). Choose a backup
   passphrase, confirm with your password, and the first backup is made right away.

- The server keeps that passphrase, encrypted with `APP_ENCRYPTION_KEY`, so backups run while nobody is
  signed in. Keep a copy in your password manager: restoring needs it, and the app can't show it again.
- The default schedule is 03:41 every night (`BACKUP_CRON`, container time zone). The app keeps the newest
  backup of each of the last 14 days and of each of the last 8 weeks (`BACKUP_KEEP_DAILY`,
  `BACKUP_KEEP_WEEKLY`), and deletes older ones. It only deletes its own files in that folder.
- Every backup is reopened and checked after it is written. A failed backup notifies the owner, and Settings
  shows the last run, the saved files (with downloads) and a warning if `/backups` isn't mapped.
- Members are told when nightly backups are turned on, turned off, or get a new passphrase.
- For a copy that survives losing the whole server, copy the folder somewhere else from time to time (another
  machine, a USB drive, a cloud backup).

### Restoring

1. In the app, **Settings → Data & backup → Restore**: choose the `.wmbackup` (or older `.dmbackup`) file, enter the passphrase it was
   made with (for nightly backups, the nightly passphrase), **Check backup**, then **Restore**.
2. It replaces the whole household. Everyone is signed out and signs in with the passwords they had then.
3. **On a new or rebuilt server:** install as above, finish `/setup` with any temporary owner, then restore.
   The backup replaces that household. Bank connections, 2FA and the AI key are re-encrypted with the new
   server's `APP_ENCRYPTION_KEY`. Turn nightly backups on again afterwards: the schedule and its passphrase
   belong to the server, not to the backup.
4. Behind a reverse proxy, allow uploads as large as the file (nginx: `client_max_body_size`).

### Receipts

Photos and PDFs attached to transactions are files in their own folder, mapped to `/receipts`. The app
refuses new receipts until that folder is mapped, because a folder inside the container is emptied by every
update.

1. **Create the folder** and let the app (uid 1001) write to it:

   ```sh
   mkdir -p /mnt/user/appdata/wyvern-money/receipts
   chown 1001:100 /mnt/user/appdata/wyvern-money/receipts
   ```

2. **Map it** to `/receipts`:
   - Route A: the `wyvern-money` template's **Receipts** path. On a container created before this setting
     existed: **Docker → wyvern-money → Edit → Add another Path, Port, Variable, Label or Device**, Config Type
     Path, Container Path `/receipts`, Host Path the folder above, then **Apply**.
   - Route B: nothing to do; the compose file maps `${WYVERN_APPDATA}/receipts`.
3. **Settings → System → Receipts** shows the folder, its free space and a warning if it isn't mapped.

- Household backups (nightly or downloaded) list each receipt but don't carry the files, so they stay small.
  Restoring on the same server finds the files again; on another server, copy this folder across too, or
  the receipts show as missing. The *Appdata Backup* plugin covers it.
- The files aren't encrypted on disk (the database isn't either): protect the share like the appdata folder.
- A receipt deleted in the app is removed at once. A file left behind when its transaction disappears (a sync
  removing it, an Undo of an import, a restore) is removed by the hourly housekeeping job after 30 days.

### Other safeguards

- **The encryption key:** keep `APP_ENCRYPTION_KEY` in your password manager. Without it, a database dump or
  appdata copy can't decrypt bank connections, 2FA secrets or the AI key. Household backups don't need it.
- **Download a backup** (Settings → Data & backup): the same encrypted file, locked with a passphrase you
  choose on the spot. Useful before a risky change, or to keep a copy off the server.
- **Database dump** (safe while running). You can schedule it with the *User Scripts* plugin:

  ```sh
  D=/mnt/user/appdata/wyvern-money/dumps
  mkdir -p "$D" && chmod 700 "$D"
  (umask 077; docker exec wyvern-money-db pg_dump -U wyvern -d wyvern_money | gzip > "$D/wyvern-money-$(date +%F).sql.gz")
  ```

  A dump is not encrypted: anyone who can read the file has the whole household. Unraid otherwise creates files that everyone
  may read and change, so keep the `umask` and `chmod`, and keep dumps in a folder that isn't shared on the network (not
  the backups share the app's own, encrypted files go to). Delete old ones: nothing else does.
- The *Appdata Backup* plugin also covers `/mnt/user/appdata/wyvern-money` (it stops containers first).
- Don't run **Tools → New Permissions** on the appdata share. Postgres needs its own file owner (uid 70), and
  resetting the owner stops the database from starting. On the backups share it is harmless.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `BuildKit is enabled but the buildx component is missing or broken` | Use `build-image.sh`, which falls back to the classic builder. Or run `DOCKER_BUILDKIT=0 docker build -t wyvern-money:latest "$SRC"`. |
| Add Container: `denied` or `manifest unknown`, and no container | **Repository** isn't `ghcr.io/aftermathlk/wyvern-money:latest`, or names a version that doesn't exist (write it without the `v`). If you build the image yourself: it isn't built yet, or has another tag. Run `build-image.sh`, check `docker images wyvern-money`, then Apply again. |
| App log: `getaddrinfo ENOTFOUND wyvern-money-db` | The containers aren't on the same network, or the DB isn't running. Both need Network Type `wyvern-money`. |
| Containers won't start after a reboot: `network wyvern-money not found` | Step A1 was skipped. Set "Preserve user defined networks", then run `docker network create wyvern-money` again. |
| `password authentication failed` | `DATABASE_URL` doesn't contain the DB password. Postgres also keeps the password from its **first** start: changing `POSTGRES_PASSWORD` later has no effect. |
| App exits: `APP_ENCRYPTION_KEY must be 32 random bytes` | Regenerate with `openssl rand -base64 32`. Only do this before you link any banks. |
| Login just reloads the login page over http | `COOKIE_SECURE` must be `auto` or `false` when `APP_URL` is `http://`. |
| Postgres `Permission denied` on its data folder | Use the pool path directly (for example `/mnt/cache/appdata/wyvern-money/postgres`), delete the half-created `postgres` folder and start again. |
| Somebody forgot their password | Docker tab → the app's icon → **Console**, then `node dist/scripts/reset-password.mjs`. It asks whose, and for a new one ([more](../../docs/wiki/troubleshooting.md#a-forgotten-password)). |
| `port is already allocated` | Change the host port and the port in `APP_URL`. |
| Nightly backup: `can’t write to the backup folder` | The host folder mapped to `/backups` isn’t writable by uid 1001: `chown 1001:100 <folder>`. |
| Settings warns the backup folder is inside the container | `/backups` isn’t mapped to a host folder. Add the **Backups** path (see [Backups](#backups)). |
| Receipts: `The receipts folder isn't mapped to a folder on the server yet` | `/receipts` isn’t mapped to a host folder. Add the **Receipts** path (see [Receipts](#receipts)). |
| Receipts: `Wyvern Money can't write to the receipts folder` | The host folder mapped to `/receipts` isn’t writable by uid 1001: `chown 1001:100 <folder>`. |
| A receipt tile says **File missing** | Its row came back (a restore, another server) without its file. Copy the receipts folder across, or attach it again. |
