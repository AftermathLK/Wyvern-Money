#!/bin/sh
# Wyvern Money container entrypoint: migrate -> (optional demo seed) -> start Next.js server.
set -e

if [ -z "$APP_ENCRYPTION_KEY" ]; then
  echo "[entrypoint] APP_ENCRYPTION_KEY is required (generate: openssl rand -base64 32)" >&2
  exit 1
fi

echo "[entrypoint] applying database migrations..."
node dist/scripts/migrate.mjs

# Same rule as the app (src/lib/env.ts): case-insensitive "true".
if [ "$(printf '%s' "$SEED_DEMO_ON_EMPTY" | tr 'A-Z' 'a-z')" = "true" ]; then
  echo "[entrypoint] SEED_DEMO_ON_EMPTY=true -> seeding Demo Mode if the database is empty"
  node dist/scripts/seed.mjs --if-empty
fi

echo "[entrypoint] starting Wyvern Money on ${HOSTNAME:-0.0.0.0}:${PORT:-3000}"
exec node server.js
