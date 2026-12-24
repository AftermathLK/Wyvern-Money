// Cron-safe (no `server-only`): scheduled backups seal files from the scheduler.
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { z } from "zod";
import { BACKUP_MAGIC } from "@/lib/legacy-names";

/**
 * Encrypted household backup file.
 *
 *   "DMBACKUP" | u32 BE header length | header JSON | AES-256-GCM ciphertext | 16-byte tag
 *
 * The header (authenticated as AAD, not secret) carries only what decryption needs. The key comes
 * from the owner's passphrase alone (scrypt), so the file restores on any Wyvern Money server, a
 * rebuilt one with a new APP_ENCRYPTION_KEY included. The passphrase is the file's only protection:
 * anyone holding both can read the whole household.
 */

const MAGIC = Buffer.from(BACKUP_MAGIC, "ascii");
export { BACKUP_EXTENSION, BACKUP_PASSPHRASE_MIN, MAX_BACKUP_BYTES } from "./constants";
/** Largest decompressed payload (gzip bomb guard). */
const MAX_PLAINTEXT_BYTES = 1024 * 1024 * 1024;

// Offline-attackable file → stronger than the login hash (2^15). ~128 MiB, well under a second.
const KDF = { N: 2 ** 17, r: 8, p: 1 } as const;
const FORMAT_VERSION = 2;

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const headerSchema = z.object({
  v: z.literal(FORMAT_VERSION),
  createdAt: z.string().max(40),
  // Bounded: the header comes from an uploaded file, and scrypt memory is 128·N·r bytes (≤ 256 MiB here).
  kdf: z.object({ N: z.number().int().min(2 ** 14).max(2 ** 18).refine((n) => (n & (n - 1)) === 0), r: z.number().int().min(1).max(8), p: z.number().int().min(1).max(2) }),
  salt: z.string().max(64),
  iv: z.string().max(32),
});
export type BackupHeader = z.infer<typeof headerSchema>;

export class BackupFormatError extends Error {}

function deriveKey(passphrase: string, salt: Buffer, kdf: BackupHeader["kdf"]): Promise<Buffer> {
  return scryptAsync(passphrase.normalize("NFKC"), salt, 32, { ...kdf, maxmem: 256 * kdf.N * kdf.r + 16 * 1024 * 1024 });
}

export async function sealBackup(plaintext: Buffer, passphrase: string): Promise<Buffer> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header: BackupHeader = {
    v: FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    kdf: { ...KDF },
    salt: salt.toString("base64url"),
    iv: iv.toString("base64url"),
  };
  const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(headerBytes.length);
  const prefix = Buffer.concat([MAGIC, len, headerBytes]);

  const key = await deriveKey(passphrase, salt, header.kdf);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(prefix);
  const body = Buffer.concat([cipher.update(await gzipAsync(plaintext, { level: 6 })), cipher.final()]);
  return Buffer.concat([prefix, body, cipher.getAuthTag()]);
}

/** Reads the cleartext header (no passphrase needed). */
export function readBackupHeader(file: Buffer): { header: BackupHeader; prefixLength: number } {
  if (file.length < MAGIC.length + 4 + 16 || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupFormatError("That isn’t a Wyvern Money backup file.");
  }
  const len = file.readUInt32BE(MAGIC.length);
  if (len > 4096 || MAGIC.length + 4 + len + 16 > file.length) throw new BackupFormatError("The backup file is damaged.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.subarray(MAGIC.length + 4, MAGIC.length + 4 + len).toString("utf8"));
  } catch {
    throw new BackupFormatError("The backup file is damaged.");
  }
  const header = headerSchema.safeParse(parsed);
  if (!header.success) throw new BackupFormatError("This backup was made by a newer or unknown version of Wyvern Money.");
  return { header: header.data, prefixLength: MAGIC.length + 4 + len };
}

export async function openBackup(file: Buffer, passphrase: string): Promise<{ header: BackupHeader; plaintext: Buffer }> {
  const { header, prefixLength } = readBackupHeader(file);
  const key = await deriveKey(passphrase, Buffer.from(header.salt, "base64url"), header.kdf);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64url"));
  decipher.setAAD(file.subarray(0, prefixLength));
  decipher.setAuthTag(file.subarray(file.length - 16));
  let compressed: Buffer;
  try {
    compressed = Buffer.concat([decipher.update(file.subarray(prefixLength, file.length - 16)), decipher.final()]);
  } catch {
    throw new BackupFormatError("Wrong passphrase, or the file was changed or damaged.");
  }
  try {
    return { header, plaintext: await gunzipAsync(compressed, { maxOutputLength: MAX_PLAINTEXT_BYTES }) };
  } catch {
    throw new BackupFormatError("The backup is too large to restore or its contents are damaged.");
  }
}
