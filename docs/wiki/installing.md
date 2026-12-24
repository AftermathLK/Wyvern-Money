# Installing

From nothing to a running Wyvern Money, then the things worth doing once: a secure address, backups, and updates.

- [What you need](#what-you-need)
- [Pick a way](#pick-a-way)
- [Docker Compose, step by step](#docker-compose-step-by-step)
- [The first start](#the-first-start)
- [A secure address (HTTPS)](#a-secure-address-https)
- [Linking your banks](#linking-your-banks)
- [Backups: three things to keep](#backups-three-things-to-keep)
- [Updating](#updating) and [going back](#going-back-to-the-version-before)
- [Moving to another machine](#moving-to-another-machine)
- [When something doesn't work](#when-something-doesnt-work)
- [Removing it](#removing-it)

## What you need

- **A computer that stays on**: a home server, a NAS, a mini PC, or an old laptop. The app checks the banks, takes the nightly
  backup and sends alerts by itself, so it should be running at night too.
- **A 64-bit system**, Intel, AMD or ARM (a Raspberry Pi needs the 64-bit version of its system).
- **Docker** with Compose 2.24 or newer (`docker compose version` prints it), or **Unraid**.
- **Memory and disk**: running takes about half a gigabyte of memory. Building the app, once now and once for each update, takes
  about 2.5 GB for a few minutes. Plan 5 GB of disk for the images and the build, plus your receipts and backups.
- **A password manager** for the few secrets below. They matter more here than usual: a lost encryption key or backup passphrase can't be replaced by anyone.

You don't need a domain name, a cloud account or an open port on your router.

## Pick a way

| Your machine | Use |
| --- | --- |
| Unraid | The [Unraid guide](../../deploy/unraid/README.md): the built-in Docker tab, or Compose Manager Plus |
| Linux, or a NAS with Docker Compose | [Docker Compose](#docker-compose-step-by-step), below |
| Windows or a Mac | The same, with Docker Desktop. Good for a look around; for every day the computer has to stay on. On Windows, type every command below in **Git Bash** (it comes with [Git](https://git-scm.com/)), not in PowerShell, which reads some of them differently and would skip the safety copy before an update |

> Wyvern Money is run every day on Unraid. The Compose steps below (installing, updating, going back) are tried from scratch on a clean Linux
> machine with every change to the code. If one isn't right on yours, please [say so](../../CONTRIBUTING.md).

There's no ready-made image to download: the image is built on your machine from the code you can read.

## Docker Compose, step by step

**1. Get the code:**

```sh
git clone https://github.com/AftermathLK/Wyvern-Money.git wyvern-money
cd wyvern-money
cp .env.example .env
chmod 600 .env
```

**2. Make the two secrets.** Keep both in your password manager as well.

```sh
openssl rand -base64 32     # for APP_ENCRYPTION_KEY
openssl rand -hex 24        # for POSTGRES_PASSWORD
```

No `openssl` (Windows)? Docker can do it:

```sh
docker run --rm node:22-alpine node -p "require('crypto').randomBytes(32).toString('base64')"
docker run --rm node:22-alpine node -p "require('crypto').randomBytes(24).toString('hex')"
```

**3. Fill in `.env`** with any text editor. Four lines matter; the comments there explain the rest.

| Line | What to put |
| --- | --- |
| `APP_ENCRYPTION_KEY=` | The first secret. It locks your bank connections and other saved keys. **Don't change it later:** what it locked can't be opened with another one. |
| `POSTGRES_PASSWORD=` | The second secret. The database keeps the one it first started with, so set it before step 4. |
| `APP_URL=` | The address people will open, such as `http://192.168.1.10:3000` (this machine's address on your network). |
| `TZ=` | Your time zone, such as `America/Chicago`. It decides when the nightly jobs run. ("Today" in the app follows the time zone of whoever sets the household up, read from their browser.) |

Is port 3000 taken? Set `APP_PORT=3030`, say, and use the same port in `APP_URL`.

**4. Build and start.** The first time takes several minutes.

```sh
docker compose up -d --build
```

**5. Check it.**

```sh
docker compose ps                                  # both "healthy" after a minute
curl -s http://127.0.0.1:3000/api/health           # {"status":"ok","db":"ok",…}; use your APP_PORT here
```

## The first start

Open the address you put in `APP_URL`. An empty database opens **/setup**, where you name the household and make its owner.

> **Do this straight away.** Whoever opens `/setup` first becomes the owner. Afterwards it is locked for good.

Then go on with [Getting started](getting-started.md): inviting the others, two-factor sign-in, passkeys, and the first steps.

**Want to look around first?** Set `SEED_DEMO_ON_EMPTY=true` in `.env` before step 4. The app then starts with a made-up
household of two people, a year of transactions and investments; the sign-in page has a button for each of them. The demo can't be turned into
your own household. To start for real, remove it with everything in it, set the line back to `false`, and start again:

```sh
docker compose down -v      # -v deletes the database, the backups and the receipts of this installation
docker compose up -d
```

## A secure address (HTTPS)

On your home network, plain `http://` is enough for most of the app. These need an `https://` address:

| Works on `http://` | Needs `https://` |
| --- | --- |
| Everything but what's on the right, on a computer or in a phone's browser | Installing the app on a phone, push notifications, passkeys |

It also keeps anyone on the same network from reading along. Two good ways:

### Tailscale (the easiest, and reachable from outside)

[Tailscale](https://tailscale.com/kb/1312/serve) puts your devices on a private network of their own, wherever they are. With it running on
the server and on each phone:

```sh
tailscale serve --bg 3000
```

It prints an address such as `https://server.your-tailnet.ts.net`, which only your own devices can open. Don't use *Funnel*, which would
open it to everyone.

### A reverse proxy you already run

Point it at the app's port. Caddy needs nothing more than this:

```
money.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

nginx needs to be told what to pass on:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $http_host;
  proxy_set_header X-Forwarded-Host $http_host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  client_max_body_size 256m;      # restoring a backup uploads it
}
```

Nginx Proxy Manager, SWAG and Traefik pass those on by themselves. Let the proxy answer only your own network or VPN if it can.

**Either way**, put the new address in `APP_URL` and run `docker compose up -d` again. When the proxy runs on the same machine, set
`APP_PORT=127.0.0.1:3000` too: then nothing but the proxy reaches the app. (Docker opens published ports past `ufw` and similar
firewalls, so a firewall rule alone may not close the port.)

Please don't put the app on the open internet; [Security](security.md) says why, and what to do if you must.

## Linking your banks

Under **Accounts**, each person links their own. None of these is needed to use the app: accounts can also be kept by hand or
filled from CSV files and PDF statements.

| Service | For | What you need |
| --- | --- | --- |
| [SimpleFIN Bridge](https://beta-bridge.simplefin.org/) | Banks and cards in the US | Your own account there (a small fee). It gives you a setup token to paste. |
| [Plaid](https://dashboard.plaid.com/) | Banks, cards, loans, investments | Your own developer account and its keys |
| [SnapTrade](https://dashboard.snaptrade.com/) | Brokerages and crypto exchanges | Your own key |

All three can only read. More in [Connecting accounts](connecting-accounts.md).

## Backups: three things to keep

1. **The household backup.** In the app: **Settings → Data & backup → Nightly backups**. It's encrypted with a passphrase you choose and
   restores on any server.
2. **The receipts.** Photos and PDFs aren't inside the household backup, so the files need a copy of their own.
3. **The secrets**: the backup passphrase, `APP_ENCRYPTION_KEY`, the database password, and the owner's password.

A backup on the same disk as the app is lost with it. Copy the files somewhere else now and then:

```sh
docker compose cp app:/backups/. ../wyvern-backups
docker compose cp app:/receipts/. ../wyvern-receipts
```

Would you rather have them in ordinary folders? In `docker-compose.yml`, replace `wyvern_backups:/backups` with `/srv/wyvern/backups:/backups` and
`wyvern_receipts:/receipts` with `/srv/wyvern/receipts:/receipts` (any folders outside the code will do), and let the app write there:
`sudo mkdir -p /srv/wyvern/backups /srv/wyvern/receipts && sudo chown 1001:1001 /srv/wyvern/*`. Copy what's in the old volumes over first.

Details and restoring: [Backups and restore](backups.md).

## Updating

Take a copy of the database, get the new code, and build it again:

```sh
git rev-parse --short HEAD        # note it: the way back
(umask 077; docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > ../wyvern-before-update.dump)
git pull
docker compose up -d --build
```

The app changes its database by itself when it starts, before it answers anyone. Then check that it's healthy, and let it check its own
books (this only reads, and prints counts, never amounts):

```sh
docker compose ps
docker compose exec app node dist/scripts/books-check.mjs
```

The copy of the database isn't encrypted (it lies beside the code folder, not in it). Keep it private, and delete it once the new version has proved itself.
`docker image prune` then removes the old image.

### Going back to the version before

```sh
git checkout <the commit you noted>
docker compose up -d --build
```

If the update had changed the database (a new file in `drizzle/`), put the copy back as well. What was entered since then is lost:

```sh
docker compose stop app
docker compose exec -T db sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < ../wyvern-before-update.dump
docker compose up -d
```

`git checkout main` returns to the newest version later. The [deployment checklist](../deployment-checklist.md) is the long form of all this,
written for Unraid.

## Moving to another machine

1. On the old one, make a household backup (**Settings → Data & backup**) and copy the receipts.
2. Install on the new one as above. A new `APP_ENCRYPTION_KEY` is fine.
3. Finish `/setup` with any name and password: the backup replaces it.
4. **Settings → Data & backup → Restore**, with the file and its passphrase. Everyone signs in with the passwords they had.
5. Put the receipts back: `docker compose cp ../wyvern-receipts/. app:/receipts`, then
   `docker compose exec -u root app sh -c 'chown -R 1001:1001 /receipts'`.
6. Turn nightly backups on again, and turn the old one off, so the banks aren't asked twice.

Passkeys work only on the address they were made on: add new ones if the address changed.

## When something doesn't work

| What you see | What to do |
| --- | --- |
| `Set APP_ENCRYPTION_KEY in .env` or `Set POSTGRES_PASSWORD in .env` | That line in `.env` is still empty. |
| `password authentication failed` in the app's log | The database password in `.env` was changed after the first start. Put the first one back. (On a new installation without data, `docker compose down -v` starts over.) |
| `APP_ENCRYPTION_KEY must be 32 random bytes` in the app's log | The key in `.env` is cut short or made up. Make one as in step 2. |
| The build stops with `Killed` or exit code 137 | The machine ran out of memory. Close other things, add swap, or build on a bigger machine. |
| Signing in leads back to the sign-in page | `COOKIE_SECURE` must be `auto` or `false` on an `http://` address. |
| The page opens on the server but not from another computer | Check `APP_PORT`, the firewall, and that `APP_URL` has the server's address, not `localhost`. |
| "The receipts folder isn't mapped…" | The `/receipts` line under `volumes:` in `docker-compose.yml` is missing. |
| Somebody forgot their password | `docker compose exec app node dist/scripts/reset-password.mjs` ([more](troubleshooting.md#a-forgotten-password)) |
| A bank or Plaid's window doesn't open | Look at **Settings → System** and at the connection's **Sync history**. |
| Anything else | `docker compose logs --tail 100 app`, and [Troubleshooting](troubleshooting.md) |

Before you post a log in an issue, take out names, addresses and account numbers.

## Removing it

```sh
docker compose down         # stops it; your data stays in Docker's volumes
docker compose down -v      # also deletes the database, the backups and the receipts, for good
```

---

## Under the hood

- `docker-compose.yml`: two services, their health checks, and the volumes `wyvern_pgdata`, `wyvern_backups` and `wyvern_receipts`.
- `Dockerfile`: `npm ci` from the lock file, `next build`, then a small image that runs as an ordinary user (uid 1001).
- `docker/entrypoint.sh`: migrations, the demo if asked for, then the server.
- Every setting: [`.env.example`](../../.env.example), and the table in [Running on Unraid](running-on-unraid.md#environment-variables).
