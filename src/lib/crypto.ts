import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { KEY_SALT } from "./legacy-names";

/**
 * AES-256-GCM vault for secrets at rest (provider configs, connection tokens, TOTP secrets, AI keys).
 * Ciphertext format: `v1:<iv>:<authTag>:<ciphertext>` (base64url). Optional AAD binds a blob to
 * its row/purpose so ciphertexts cannot be swapped between rows.
 */

const VERSION = "v1";
let cachedKey: Buffer | null = null;

export class EncryptionKeyError extends Error {}

export function getEncryptionKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = process.env.APP_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new EncryptionKeyError(
      "APP_ENCRYPTION_KEY is not set. Generate one with: openssl rand -base64 32",
    );
  }
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, "hex");
  if (!key) {
    try {
      const b = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
      if (b.length === 32) key = b;
    } catch {
      /* fall through */
    }
  }
  if (!key) {
    if (raw.length < 32) {
      throw new EncryptionKeyError(
        "APP_ENCRYPTION_KEY must be 32 random bytes (base64 or hex) or a passphrase of at least 32 characters.",
      );
    }
    key = Buffer.from(hkdfSync("sha256", raw, KEY_SALT, "app-encryption-key-v1", 32));
  }
  cachedKey = key;
  return key;
}

export function encryptString(plaintext: string, aad?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(":");
}

export function decryptString(payload: string, aad?: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error("Unsupported ciphertext format");
  const [, ivB64, tagB64, ctB64] = parts;
  const decipher = createDecipheriv("aes-256-gcm", getEncryptionKey(), Buffer.from(ivB64, "base64url"));
  if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
}

export function encryptJson(value: unknown, aad?: string): string {
  return encryptString(JSON.stringify(value), aad);
}

export function decryptJson<T>(payload: string, aad?: string): T {
  return JSON.parse(decryptString(payload, aad)) as T;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** URL-safe random token (default 32 bytes = 256 bits). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Constant-time string comparison (length-independent leak only). */
export function safeEqual(a: string, b: string): boolean {
  const ab = createHash("sha256").update(a).digest();
  const bb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ab, bb) && a.length === b.length;
}

/** Show only the last 4 characters of a secret, for UI hints. */
export function maskSecret(secret: string | null | undefined): string | null {
  if (!secret) return null;
  return secret.length <= 4 ? "••••" : `••••${secret.slice(-4)}`;
}
