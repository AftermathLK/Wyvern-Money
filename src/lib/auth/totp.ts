import { createHmac, randomBytes } from "node:crypto";
import { sha256Hex } from "@/lib/crypto";
import type { RecoveryCode } from "@/lib/db/schema/types";

/** RFC 6238 TOTP (HMAC-SHA1, 30 s period, 6 digits) — no third-party dependency. */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD = 30;
export const TOTP_DIGITS = 6;
export const TOTP_ISSUER = "Wyvern Money";

/** AAD binding a user's encrypted TOTP secret to that user. */
export const totpSecretAad = (userId: string) => `totp:${userId}`;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function currentStep(now = Date.now()): number {
  return Math.floor(now / 1000 / TOTP_PERIOD);
}

export function totpCode(secretB32: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", base32Decode(secretB32)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/**
 * Verify a code within ±window steps. Returns the matched step, or null.
 * Codes at or before `lastUsedStep` are rejected (replay protection).
 */
export function verifyTotp(
  secretB32: string,
  code: string,
  opts: { window?: number; lastUsedStep?: number | null; now?: number } = {},
): number | null {
  const normalized = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return null;
  const window = opts.window ?? 1;
  const step = currentStep(opts.now);
  for (let offset = -window; offset <= window; offset++) {
    const s = step + offset;
    if (opts.lastUsedStep != null && s <= opts.lastUsedStep) continue;
    if (totpCode(secretB32, s) === normalized) return s;
  }
  return null;
}

export function buildOtpauthUri(secretB32: string, accountName: string): string {
  const label = encodeURIComponent(`${TOTP_ISSUER}:${accountName}`);
  const params = new URLSearchParams({
    secret: secretB32,
    issuer: TOTP_ISSUER,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z2-7]/g, "");
}

/** 10 single-use codes like `K7QF-2MZX-PA`; only SHA-256 hashes are stored. */
export function generateRecoveryCodes(count = 10): { plain: string[]; hashed: RecoveryCode[] } {
  const plain: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = base32Encode(randomBytes(7)).slice(0, 10);
    plain.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 10)}`);
  }
  return {
    plain,
    hashed: plain.map((c) => ({ hash: sha256Hex(normalizeRecoveryCode(c)), usedAt: null })),
  };
}

/** Returns the updated code list if `input` matches an unused code, else null. */
export function consumeRecoveryCode(codes: RecoveryCode[], input: string): RecoveryCode[] | null {
  const hash = sha256Hex(normalizeRecoveryCode(input));
  const idx = codes.findIndex((c) => c.hash === hash && !c.usedAt);
  if (idx === -1) return null;
  return codes.map((c, i) => (i === idx ? { ...c, usedAt: new Date().toISOString() } : c));
}
