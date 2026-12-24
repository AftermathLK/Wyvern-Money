/**
 * Typed accessors for server environment variables (read lazily so `next build` never needs them).
 * An empty value means "unset": Unraid Docker-tab templates pass every variable, even blank ones.
 */

export function getAppUrl(): string {
  return (process.env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

export function cookieSecureMode(): "auto" | "true" | "false" {
  const v = (process.env.COOKIE_SECURE?.trim() || "auto").toLowerCase();
  return v === "true" || v === "false" ? v : "auto";
}

export function sessionTtlMs(): number {
  const days = Number(process.env.SESSION_TTL_DAYS?.trim() || 30);
  const safe = Number.isFinite(days) && days >= 1 && days <= 365 ? days : 30;
  return safe * 24 * 60 * 60 * 1000;
}

export function trustedProxyEnv(): { header: string; secret: string | null } {
  const secret = process.env.TRUSTED_PROXY_SECRET?.trim();
  return {
    header: (process.env.TRUSTED_PROXY_HEADER?.trim() || "Remote-Email").toLowerCase(),
    secret: secret && secret.length >= 16 ? secret : null,
  };
}

export function cronEnabled(): boolean {
  return (process.env.CRON_ENABLED?.trim() || "true").toLowerCase() !== "false";
}

export function cronExpression(name: "SYNC_CRON" | "SNAPSHOT_CRON" | "QUOTES_CRON" | "NOTIFY_CRON" | "BACKUP_CRON" | "EMAIL_CRON"): string {
  // QUOTES_CRON: three refreshes on weekdays (server TZ) — mid-morning, midday and after the close.
  // NOTIFY_CRON: new-transaction / budget alerts and pushes held by quiet hours.
  // SYNC_CRON avoids the top of the hour, when aggregators such as SimpleFIN are busiest.
  // BACKUP_CRON: nightly, clear of the syncs (:23), snapshots (00:30) and housekeeping (:17).
  // EMAIL_CRON: bank alerts inboxes, every 15 minutes (off the quarter hours the other jobs use).
  const defaults = {
    SYNC_CRON: "23 */6 * * *",
    SNAPSHOT_CRON: "30 0 * * *",
    QUOTES_CRON: "15 10,13,17 * * 1-5",
    NOTIFY_CRON: "*/10 * * * *",
    BACKUP_CRON: "41 3 * * *",
    EMAIL_CRON: "4,19,34,49 * * * *",
  } as const;
  return process.env[name]?.trim() || defaults[name];
}

/** Folder for scheduled household backups (the image sets /backups; dev falls back to ./backups). */
export function backupDir(): string {
  return process.env.BACKUP_DIR?.trim() || `${process.cwd()}/backups`;
}

/** Folder for receipt files (the image sets /receipts, mapped to appdata; dev falls back to ./receipts). */
export function receiptsDir(): string {
  return process.env.RECEIPTS_DIR?.trim() || `${process.cwd()}/receipt-files`;
}

/** Scheduled-backup retention: the newest backup of each of the last N days, and of each of the last M weeks. */
export function backupKeep(): { daily: number; weekly: number } {
  const int = (v: string | undefined, fallback: number, max: number) => {
    const n = Number(v?.trim() || fallback);
    return Number.isInteger(n) && n >= 1 && n <= max ? n : fallback;
  };
  return { daily: int(process.env.BACKUP_KEEP_DAILY, 14, 365), weekly: int(process.env.BACKUP_KEEP_WEEKLY, 8, 520) };
}

export function seedDemoOnEmpty(): boolean {
  return (process.env.SEED_DEMO_ON_EMPTY?.trim() || "false").toLowerCase() === "true";
}
