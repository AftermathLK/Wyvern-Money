# Deployment checklist

For whoever runs the server. The commands are for Unraid with the built-in Docker tab (route A in
[deploy/unraid/README.md](../deploy/unraid/README.md)); notes say where Compose Manager Plus (route B) differs.

In the Unraid terminal, set these once per session:

```sh
SRC=/mnt/user/appdata/wyvern-money/source   # the code, only if you build the image yourself
PORT=3000                                   # the app's host port, if changed
DB=wyvern_money DBUSER=wyvern               # the database's name and user, if changed
```

## 1. Going live (once)

**Server**
- [ ] Docker settings: **Preserve user defined networks: Yes**, then `docker network create wyvern-money`.
- [ ] Folders created, each on purpose:
  - database: `/mnt/user/appdata/wyvern-money/postgres` (a pool/SSD; never run **New Permissions** on it);
  - nightly backups: e.g. `/mnt/user/backups/wyvern-money`, on the array rather than the database's pool;
  - receipts: `/mnt/user/appdata/wyvern-money/receipts`.
  - The backups and receipts folders belong to the app's user: `chown 1001:100 <folder>`.
- [ ] Secrets generated (`openssl rand -base64 32` for `APP_ENCRYPTION_KEY`, `openssl rand -hex 24` for the database
  password) and **both saved in a password manager**. Without `APP_ENCRYPTION_KEY`, bank connections and
  two-factor secrets in a database copy can't be read.
- [ ] Containers created from the templates; **Backups** and **Receipts** paths mapped; `SEED_DEMO_ON_EMPTY`
  is `false` for a real household (the demo household can't be turned into a real one).
- [ ] Autostart on for both, `wyvern-money-db` above `wyvern-money`.
- [ ] `curl -s http://127.0.0.1:$PORT/api/health` returns `"status":"ok"`.

**In the app**
- [ ] **/setup** done; the owner's password is in a password manager (backups and restores ask for it).
- [ ] Members invited; **two-factor sign-in on for everyone** (each person, Settings → Account).
- [ ] Remote access through a VPN (Tailscale, WireGuard), or HTTPS on a proxy limited to LAN/VPN. `APP_URL` is the
  address people open; over `http://`, `COOKIE_SECURE` is `auto`.
- [ ] Banks linked and a first sync done (Accounts); Data coverage shows no stale feeds.
- [ ] **Nightly backups on** (Settings → Data & backup): the passphrase is stored apart from the files, the first
  backup was written, and the card shows no folder warning.
- [ ] Settings → System: every job listed; the Receipts card shows its folder with free space and no warning.
- [ ] One backup downloaded and kept off the server.
- [ ] A restore tried once ([restore drill](#restore-drill)).

## 2. Every update

### Before

- [ ] Did you change the code yourself? `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` pass, it was
  clicked through with no console errors, and it is committed where the server gets its code.
- [ ] Read what's new ([CHANGELOG.md](../CHANGELOG.md)), and note what this update needs beyond the image:
  - a change to the database (a new migration in `drizzle/`): then the dump below matters most;
  - a new container path, variable or host folder (the template must change too: see Deploy, step 4).

### Deploy

1. Note what runs now, for a rollback: the version (**Settings → System** shows it), and the image:

   ```sh
   OLD=$(docker inspect -f '{{.Image}}' wyvern-money); echo "$OLD" | cut -c8-19
   ```

2. Dump the database (it's quick and safe while running):

   ```sh
   P=/mnt/user/appdata/wyvern-money/predeploy
   mkdir -p "$P" && chmod 700 "$P"
   D=$P/$DB-$(date +%Y%m%d-%H%M).dump
   (umask 077; docker exec wyvern-money-db pg_dump -U "$DBUSER" -d "$DB" -Fc > "$D") && ls -la "$D"
   ```

   A dump isn't encrypted: it holds the whole household in readable form. Keep it in appdata, never in a
   synced folder or a repository. Unraid's shell creates files readable and writable by everyone (umask 000), hence the
   `umask 077` and `chmod 700`: the file should list as `-rw-------`.

3. Only if you build the image yourself: get the new code and build it.

   ```sh
   git -C "$SRC" pull
   sh "$SRC/deploy/unraid/build-image.sh"
   ```

   It ends with `Built wyvern-money:latest.` If you work on the code elsewhere, `sh deploy/tree-hash.sh` prints the same
   fingerprint in both places when the server has exactly your code.

4. Only if the update adds a path, a variable or a folder: create the host folder (`mkdir -p`, `chown 1001:100`)
   and add the entry on the container's **Edit** page (**Add another Path, Port, Variable, Label or Device**).
   Templates in `deploy/unraid/templates/` show the intended entries.

5. Docker tab → **Check for Updates**, then **apply update** beside `wyvern-money`. With an image you built: `wyvern-money` → **Edit** → **Apply**.
   Migrations run on start, before the app answers.

Route B: steps 1 to 4 are the same (folders come from the stack's `.env`); step 5 is **Update Stack**.

### After

- [ ] Running and healthy (about a minute after Apply):

  ```sh
  docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' wyvern-money
  ```

- [ ] Every migration applied: the two numbers are the same.

  ```sh
  docker exec wyvern-money-db psql -U "$DBUSER" -d "$DB" -tAc 'select count(*) from drizzle.__drizzle_migrations'
  docker exec wyvern-money sh -c 'ls drizzle/*.sql | wc -l'
  ```

- [ ] No errors since the start, and the health check answers:

  ```sh
  docker logs --since 10m wyvern-money 2>&1 | grep -iE 'error|fail'
  curl -s http://127.0.0.1:$PORT/api/health
  ```

- [ ] The books check passes. It only reads (its database connection refuses writes) and prints counts, never
  amounts; it exits 1 when something fails.

  ```sh
  docker exec wyvern-money node dist/scripts/books-check.mjs
  ```

- [ ] In the app: open the pages the update touched, then **Settings → System** (jobs listed, Receipts folder
  without warnings) and **Settings → Data & backup** (nightly folder without warnings). The browser console shows
  no errors. An installed phone app may show the old version until it's reopened.
- [ ] Written down somewhere: the version, the dump file, the old image, what was checked.
- [ ] Some days later, once the new version has proved itself: `docker image prune -f` frees the old image.
  After that, an image you built yourself can't be rolled back to without building it again.

## 3. Rolling back

Use this when the new version won't start, the health check fails, or something important is broken and can't
wait for a fix.

**Code only.** Use this when the update had no migration, or its migration only added tables, or columns with a
default, which the old code ignores.

- **The ready-made image:** `wyvern-money` → **Edit**, write the version before in **Repository** instead of `latest`, such as
  `ghcr.io/aftermathlk/wyvern-money:0.1.0`, then **Apply**. Route B: `WYVERN_VERSION=0.1.0` in the stack's `.env`, then **Update Stack**. It stays on that
  version until you write `latest` again.
- **An image you built:** give the old one its name back, then **Edit → Apply**. This works only while it exists (before `docker image prune`).

  ```sh
  docker tag "$OLD" wyvern-money:latest     # OLD from Deploy step 1; `docker images -a` lists untagged images
  ```

  Route B builds the image from the code, so there: the older code in `SRC` (`git -C "$SRC" checkout <version>`), then **Update Stack**.

**Code and data.** Use this when a migration changed existing data, or the data itself was damaged. Everything recorded
after the dump is lost: syncs fetch the bank side again, but edits made in the app since the dump must be
redone.

```sh
docker stop wyvern-money
docker exec wyvern-money-db dropdb -U "$DBUSER" "$DB"
docker exec wyvern-money-db createdb -U "$DBUSER" -O "$DBUSER" "$DB"
docker exec -i wyvern-money-db pg_restore -U "$DBUSER" -d "$DB" --no-owner < "$D"
```

Then go back to the image of before, as under **Code only**. Receipt files added after the dump stay in the folder unused and are removed by the hourly
housekeeping job 30 days later; receipts deleted after the dump come back as rows whose file is missing.

Rehearse the restore itself with the [restore drill](#restore-drill). Dropping and recreating the real database is the one
step the drill leaves out.

A household backup (Settings → Data & backup → Restore) is the other way back. It replaces one household's data
in the current schema, and needs the owner's password and the backup's passphrase.

## 4. Routine checks

**Monthly**
- [ ] Settings → System: every job ran recently and shows OK.
- [ ] The newest nightly backup is from last night; copy one off the server (another disk, a cloud drive you
  control).
- [ ] Accounts → Data coverage: no feed needs reconnecting or has gone stale.
- [ ] The books check passes (`docker exec wyvern-money node dist/scripts/books-check.mjs`).
- [ ] Free space on the Receipts card and the backups card.
- [ ] Old dumps pruned and private. Keep the newest few; they're unencrypted. Files from before the `umask` step
  can be locked with `chmod 700 <folder>` and `chmod 600 <folder>/*.dump`.

  ```sh
  ls -t /mnt/user/appdata/wyvern-money/predeploy/*.dump | tail -n +6     # what would go; then append | xargs rm --
  ```

**Twice a year**
- [ ] The restore drill below.
- [ ] `APP_ENCRYPTION_KEY`, the database password, the owner's password and the backup passphrase are all still in
  the password manager.
- [ ] PostgreSQL stays on major version 16 (`postgres:16-alpine`). A minor update is safe. A move to 17 needs a
  dump and restore, never just a new tag.

### Restore drill

This restores the newest dump into a scratch database beside the real one, compares it, then removes it. The real
database and the app aren't touched.

```sh
D=$(ls -t /mnt/user/appdata/wyvern-money/predeploy/*.dump | head -n 1); echo "$D"
docker exec wyvern-money-db createdb -U "$DBUSER" "${DB}_drill"
time docker exec -i wyvern-money-db pg_restore -U "$DBUSER" -d "${DB}_drill" --no-owner < "$D"; echo "pg_restore exit $?"

# Row counts of every table, in both databases (names and numbers only)
Q="select table_schema||'.'||table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema in ('public','drizzle') and table_type='BASE TABLE' order by 1"
for db in "$DB" "${DB}_drill"; do
  docker exec wyvern-money-db psql -U "$DBUSER" -d "$db" -tA -F ' ' -c "$Q" > /tmp/drill-count-$db.txt
done
diff /tmp/drill-count-$DB.txt /tmp/drill-count-${DB}_drill.txt && echo 'all counts equal'

# Tables, indexes and constraints that differ (\restrict lines carry a random key, so they're left out)
for db in "$DB" "${DB}_drill"; do
  docker exec wyvern-money-db pg_dump -U "$DBUSER" -d "$db" --schema-only --no-owner --no-privileges | grep -v '^\\' > /tmp/drill-schema-$db.sql
done
diff /tmp/drill-schema-$DB.sql /tmp/drill-schema-${DB}_drill.sql | grep -E '^[<>] -- Name:'

docker exec wyvern-money-db dropdb -U "$DBUSER" "${DB}_drill"
rm /tmp/drill-count-$DB*.txt /tmp/drill-schema-$DB*.sql
```

A good drill shows `pg_restore exit 0` with no messages, and differences only where something happened after
the dump: in the diffs, `<` is the live database and `>` the copy. Rows added since make live counts higher; an
update deployed since adds its migration and its new tables on the `<` side.

For a household backup, the wiki's tip applies: restore one onto a second instance (a throwaway pair of
containers) once, so you know the passphrase and the file work.
