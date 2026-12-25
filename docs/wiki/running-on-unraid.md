# Running on Unraid

This page is for whoever maintains the server. The full step-by-step guide is
`deploy/unraid/README.md` in the project folder; this page summarizes it.

## What runs

Two containers on a custom Docker network:

| Container | Image | Purpose |
| --- | --- | --- |
| `wyvern-money-db` | PostgreSQL 16 | The database. Data sits in an appdata folder. |
| `wyvern-money` | `ghcr.io/aftermathlk/wyvern-money`, ready-made | The app (Next.js). Port 3000 inside; you publish a host port. |

The image is made by GitHub from the repository's code for each version. It can also be built on the server, from its own copy of the code, by
`deploy/unraid/build-image.sh`, which falls back to the classic builder if BuildKit's buildx is missing.

There are two routes: the built-in **Docker tab** with templates (Route A), or the **Compose Manager Plus** plugin
(Route B). Both are described in the deploy guide.

## Deploy and update

1. Take a database dump from the database container (`pg_dump -Fc`) and keep it in the appdata folder. A household backup from
   **Settings → Data & backup** is the other safety net.
2. On the Docker tab, click **Check for Updates**, then **apply update** beside `wyvern-money`. Migrations run on start, before the app serves requests.
3. To go back, write the version before in the container's **Repository** field instead of `latest`, such as `ghcr.io/aftermathlk/wyvern-money:0.1.0`.

If you build the image on the server: `git -C /mnt/user/appdata/wyvern-money/source pull`, then
`sh /mnt/user/appdata/wyvern-money/source/deploy/unraid/build-image.sh`, then `wyvern-money` → **Edit** → **Apply**.

The [deployment checklist](../deployment-checklist.md) is the full routine: going live, every update, rolling
back, and routine checks.

## Environment variables

Set in the Docker template (or `.env` with Compose). Blank values count as unset.

| Variable | Default | Notes |
| --- | --- | --- |
| `APP_URL` | `http://localhost:3000` | The address people open. Use the HTTPS address when you have one. |
| `APP_ENCRYPTION_KEY` | none (required) | 32 random bytes. Encrypts bank logins and tokens. **Losing it makes stored credentials unreadable.** Save it in a password manager. |
| `COOKIE_SECURE` | `auto` | `auto`, `true` or `false`. Use `auto`/`false` for plain `http://`. |
| `SESSION_TTL_DAYS` | `30` | Days until everyone has to sign in again, counted from the sign-in. |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `wyvern` / set / `wyvern_money` | The password is set on the database's first start; changing it later does nothing. Keep it URL-safe. |
| `TZ` | set to your zone (the example file uses `America/Chicago`) | Container time zone; used for the schedules. |
| `SEED_DEMO_ON_EMPTY` | `false` | `true` loads the demo household on an empty database. Leave `false` for a real household. |
| `CRON_ENABLED` | `true` | Turns the in-process scheduler on or off. |
| `SYNC_CRON` | `23 */6 * * *` | Bank syncs. |
| `SNAPSHOT_CRON` | `30 0 * * *` | Daily balance and holdings snapshots. |
| `QUOTES_CRON` | `15 10,13,17 * * 1-5` | Investment quote refresh (weekdays). |
| `NOTIFY_CRON` | `*/10 * * * *` | Alerts and held pushes. |
| `BACKUP_CRON` | `41 3 * * *` | Nightly household backups for households that turned them on. |
| `EMAIL_CRON` | `4,19,34,49 * * * *` | Reads each person's bank alerts inbox (see [Email alerts](email-alerts.md)). |
| `BACKUP_DIR` | `/backups` in the image | Where nightly backups are written. Map it to a host folder. |
| `RECEIPTS_DIR` | `/receipts` in the image | Where receipt photos and PDFs are kept. Map it to a host folder (receipts are refused until it is). |
| `BACKUP_KEEP_DAILY` / `BACKUP_KEEP_WEEKLY` | `14` / `8` | Retention. |
| `TRUSTED_PROXY_HEADER` / `TRUSTED_PROXY_SECRET` | `Remote-Email` / blank | Optional reverse-proxy sign-in. Honored only with a secret of 16+ characters and the owner's switch on. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | generated | Push keys; generated and stored encrypted when blank. |
| `PLAID_*`, `SNAPTRADE_*` | blank | Optional provider keys; the same can be saved in the app, encrypted. SimpleFIN needs none. |
| `APP_PORT` (Compose) | `3000` | Host port. |

Demo sign-in details are in `src/lib/demo/constants.ts`. Don't use demo passwords on a real household.

## HTTPS

Installing the app and push notifications need HTTPS. Options:

- **Tailscale Serve** or a similar tunnel that gives an HTTPS address. Set `APP_URL` to it.
- A **reverse proxy** you already run (for example Nginx Proxy Manager or SWAG) pointing at `http://<unraid-ip>:<port>`.
  Set `APP_URL=https://…` and recreate the container.
- Keep the app off the public internet unless you have to; if you do, require 2FA for everyone.

The sign-in lockout goes by the visitor's address, which the proxy passes on as the last entry of `X-Forwarded-For`
(Tailscale Serve, Nginx Proxy Manager, SWAG, Caddy and Traefik do this by themselves). With a second proxy or a CDN in front,
have the inner proxy use the real visitor address (nginx: `real_ip_header`), or everyone shares the outer one's.

## Proxy sign-in (optional)

With `TRUSTED_PROXY_SECRET` set and the switch on in Settings → Household, a sign-in proxy (Authelia, Authentik,
oauth2-proxy) can sign people in with a header. Wyvern Money doesn't check which address a request came from: it
trusts the shared secret. So:

- The proxy must set `x-wyvern-proxy-secret` and the identity header (`TRUSTED_PROXY_HEADER`, default `Remote-Email`)
  itself on every request, replacing whatever the browser sent, never passing them through.
- The app's port should be reachable only through that proxy (not published to the LAN, or firewalled), so nobody
  can send those headers straight to the app.
- Anyone holding the secret can sign in as any active person without 2FA. Use a long random value (the app needs 16+
  characters) and keep it out of shared files.

Switching it on asks for the owner's password (and a 2FA code, if 2FA is on). Leave it off if you don't run such a proxy.

## Health check

- `GET /api/health` returns `{"status":"ok","db":"ok",…}` (HTTP 200) when the database answers, and 503 otherwise.
  It exposes no data.
- The container's own healthcheck calls it every 30 seconds. "Healthy" on the Docker tab means it answers.
- From the Unraid terminal: `curl -s http://127.0.0.1:3000/api/health` (use your host port).

## Logs

- `docker logs -f wyvern-money` for the app; `docker logs -f wyvern-money-db` for the database.
- Scheduled jobs, when they last ran and whether they worked, are on **System** in the app (admins). How much each did is in the
  app's log: `docker logs wyvern-money 2>&1 | grep '\[cron\]'`.

## Backups

- Keep the nightly backup folder on a share that isn't the appdata or cache pool, and copy it off the machine
  (another disk or a cloud drive you control).
- The folder must be writable by uid 1001: `chown 1001:100 <folder>`.
- Test a restore onto a scratch database now and then.
- Receipts live in their own folder (`/mnt/user/appdata/wyvern-money/receipts` by default, also `chown 1001:100`).
  Household backups don't carry those files: the *Appdata Backup* plugin, or your own copy, covers them. See
  [Receipts](receipts.md#backups).

---

## Under the hood

- Image: `Dockerfile` (multi-stage, `node:22-alpine`, Next standalone output). It must build with the classic builder:
  no `RUN --mount`, no `# syntax=` line.
- Entrypoint `docker/entrypoint.sh`: migrate, optional demo seed, then `node server.js`. Migrations live in `drizzle/`.
- Compose: `docker-compose.yml` (two services, healthchecks, named volumes `wyvern_pgdata`, `wyvern_backups`, `wyvern_receipts`).
  The Unraid copies are `deploy/unraid/docker-compose.yml` and `deploy/unraid/templates/*.xml`; keep them in step
  with the root file.
- Scheduler: `src/instrumentation.ts` starts `src/lib/cron/scheduler.ts` (in-process `node-cron`; no Redis, no
  extra containers).
- Env access: `src/lib/env.ts` (treats empty values as unset).
