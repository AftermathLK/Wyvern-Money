// Plain (server): read-only AI access tokens. Nothing here touches the database.
import { createHash, randomBytes } from "node:crypto";
import { TOKEN_PREFIX } from "./rules";

export { cleanTokenName } from "./rules";

/** 32 random bytes, base64url: 43 characters. */
const TOKEN_RE = /^dm_[A-Za-z0-9_-]{43}$/;

/** A new token: shown once; only its hash is stored. */
export function newAccessToken(): { token: string; hash: string; hint: string } {
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { token, hash: hashAccessToken(token), hint: tokenHint(token) };
}

export function hashAccessToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The first characters, to tell tokens apart in a list. */
export function tokenHint(token: string): string {
  return `${token.slice(0, TOKEN_PREFIX.length + 4)}…`;
}

/** The token of an `Authorization: Bearer dm_…` header, or null for anything else. */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header || header.length > 200) return null;
  const m = /^Bearer[ ]+(\S+)[ ]*$/i.exec(header);
  return m && TOKEN_RE.test(m[1]) ? m[1] : null;
}

/**
 * In-memory counter per key over a sliding minute window (one app container by design): requests per
 * token, and wrong tokens per network address.
 */
export class WindowLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 2000,
  ) {}

  /** Whether `key` is still under its limit (doesn't count). */
  allowed(key: string): boolean {
    return this.recent(key).length < this.limit;
  }

  /** Counts one for `key`; false when that goes over the limit. */
  hit(key: string): boolean {
    const list = this.recent(key);
    list.push(this.now());
    this.hits.set(key, list);
    if (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined && oldest !== key) this.hits.delete(oldest);
    }
    return list.length <= this.limit;
  }

  private recent(key: string): number[] {
    const since = this.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }
}
