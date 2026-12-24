# Wyvern Money — multi-stage production image (Node 22 LTS, Alpine, Next.js standalone output)
# Deliberately builds with BOTH BuildKit and the classic builder (Unraid often ships Docker without
# buildx), so no `# syntax=` directive and no `RUN --mount=...`.

ARG NODE_IMAGE=node:22-alpine

# ---- base -------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# ---- deps: install exactly what package-lock.json pins -----------------------------------------
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force

# ---- builder: next build (standalone) + bundled migrate/seed scripts ---------------------------
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ---- runner: minimal runtime --------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    BACKUP_DIR=/backups \
    RECEIPTS_DIR=/receipts

# /backups: nightly household backups; /receipts: photos and PDFs attached to transactions. Map both
# to host folders (writable by uid 1001), or they are lost whenever the container is recreated (the app
# refuses receipts until /receipts is mapped); a new named volume copies the folder's owner.
RUN apk add --no-cache tzdata wget \
 && addgroup -S -g 1001 nodejs \
 && adduser -S -u 1001 -G nodejs wyvern \
 && mkdir -p /backups /receipts \
 && chown wyvern:nodejs /backups /receipts

COPY --from=builder --chown=wyvern:nodejs /app/.next/standalone ./
COPY --from=builder --chown=wyvern:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=wyvern:nodejs /app/public ./public
COPY --from=builder --chown=wyvern:nodejs /app/drizzle ./drizzle
COPY --from=builder --chown=wyvern:nodejs /app/dist/scripts ./dist/scripts
COPY --chown=wyvern:nodejs docker/entrypoint.sh ./entrypoint.sh
# A copy of the source made on Windows can have CRLF line ends, which would fail in Alpine's sh.
RUN sed -i 's/\r$//' ./entrypoint.sh

USER wyvern
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

ENTRYPOINT ["sh", "./entrypoint.sh"]
