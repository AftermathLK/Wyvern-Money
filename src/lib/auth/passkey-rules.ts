/**
 * Passkey rules (plain): which address may use passkeys, a suggested name, and the one-time challenge
 * store. The WebAuthn checks themselves are in `passkeys.ts`; the actions in `actions/passkeys.ts`.
 */

/** Passkeys one person may keep. */
export const PASSKEYS_MAX = 10;
export const PASSKEY_NAME_MAX = 60;
/** A challenge is good for this long, once. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** Pending challenges held at once (the oldest goes first when full). */
export const CHALLENGES_MAX = 500;

export interface RelyingParty {
  /** The page's origin, e.g. `https://wyvern.example.ts.net:8443`. */
  origin: string;
  /** Its host name without the port: the WebAuthn relying party id. */
  rpId: string;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The relying party for a request, from the browser's Origin and the Host it used (a proxy's
 * X-Forwarded-Host first). Null where browsers don't allow passkeys: plain http (except `localhost`),
 * an IP address, or an Origin that isn't the Host.
 */
export function relyingParty(originHeader: string | null, host: string | null): RelyingParty | null {
  if (!originHeader || originHeader === "null" || !host) return null;
  let url: URL;
  try {
    url = new URL(originHeader);
  } catch {
    return null;
  }
  if (url.host.toLowerCase() !== host.trim().toLowerCase()) return null;
  const name = url.hostname.toLowerCase();
  if (!name || IPV4.test(name) || name.startsWith("[")) return null;
  if (url.protocol === "https:" || (url.protocol === "http:" && name === "localhost")) return { origin: url.origin, rpId: name };
  return null;
}

/** A name to start from when adding a passkey: the device the browser runs on. */
export function suggestedPasskeyName(userAgent: string): string {
  const ua = userAgent || "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  if (/Linux/.test(ua)) return "Linux";
  return "Passkey";
}

/** A typed name, trimmed and with runs of spaces collapsed; null when empty or too long. */
export function cleanPasskeyName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").trim();
  return name && name.length <= PASSKEY_NAME_MAX ? name : null;
}

export interface PendingChallenge {
  kind: "register" | "signin";
  challenge: string;
  rp: RelyingParty;
  /** The person adding a passkey (register only). */
  userId: string | null;
  sessionId: string | null;
}

/**
 * One-time challenges, held in memory: one app process serves every request, and a restart only
 * means trying again. `take` removes the challenge whatever it finds, so each one is checked once.
 */
export class ChallengeStore {
  private readonly items = new Map<string, PendingChallenge & { expiresAt: number }>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs = CHALLENGE_TTL_MS,
    private readonly max = CHALLENGES_MAX,
  ) {}

  put(id: string, pending: PendingChallenge): void {
    const now = this.now();
    for (const [k, v] of this.items) if (v.expiresAt <= now) this.items.delete(k);
    while (this.items.size >= this.max) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
    }
    this.items.set(id, { ...pending, expiresAt: now + this.ttlMs });
  }

  take(id: string | null | undefined, kind: PendingChallenge["kind"]): PendingChallenge | null {
    if (!id) return null;
    const item = this.items.get(id);
    this.items.delete(id);
    if (!item || item.expiresAt <= this.now() || item.kind !== kind) return null;
    return { kind: item.kind, challenge: item.challenge, rp: item.rp, userId: item.userId, sessionId: item.sessionId };
  }

  get size(): number {
    return this.items.size;
  }
}
