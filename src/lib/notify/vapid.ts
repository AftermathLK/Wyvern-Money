import { and, eq, sql } from "drizzle-orm";
import { generateVAPIDKeys } from "web-push";
import { decryptString, encryptString } from "@/lib/crypto";
import { db } from "@/lib/db";
import { pushSubscriptions, systemSettings } from "@/lib/db/schema";
import { getAppUrl } from "@/lib/env";
import { loggableError } from "@/lib/log-error";

/**
 * VAPID keys for Web Push. `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` from the environment win;
 * otherwise a pair is generated once and persisted in `system_settings` (private key AES-GCM
 * encrypted with APP_ENCRYPTION_KEY). Rotating keys invalidates every browser subscription.
 * Cron-safe (no server-only).
 */

const SETTING_KEY = "vapid_keys";
const AAD = "vapid-private-key";

interface StoredVapid {
  publicKey: string;
  encryptedPrivateKey: string;
  createdAt: string;
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
  source: "env" | "generated";
}

declare global {
  var __wyvernVapid: VapidConfig | undefined;
}

/** `mailto:` or `https:` contact the push services may use. Apple rejects localhost subjects. */
export function vapidSubject(): string {
  const env = process.env.VAPID_SUBJECT?.trim();
  if (env && /^(mailto:|https:\/\/)/i.test(env)) return env;
  const app = getAppUrl();
  if (app.startsWith("https://") && !/\/\/(localhost|127\.0\.0\.1)/.test(app)) return app;
  return "mailto:wyvern-money@example.com";
}

async function readStored(): Promise<StoredVapid | null> {
  const row = await db.query.systemSettings.findFirst({ where: eq(systemSettings.key, SETTING_KEY) });
  const v = row?.value as Partial<StoredVapid> | undefined;
  return v?.publicKey && v.encryptedPrivateKey ? (v as StoredVapid) : null;
}

/**
 * The stored private key can't be decrypted: APP_ENCRYPTION_KEY changed under an existing database.
 * Swap in a new pair (compare-and-swap, so concurrent callers converge on one) and drop the
 * subscriptions made for the old public key — they can't receive pushes any more.
 */
async function replaceUnreadable(old: StoredVapid): Promise<StoredVapid> {
  const keys = generateVAPIDKeys();
  const next: StoredVapid = { publicKey: keys.publicKey, encryptedPrivateKey: encryptString(keys.privateKey, AAD), createdAt: new Date().toISOString() };
  const swapped = await db
    .update(systemSettings)
    .set({ value: next, updatedAt: new Date() })
    .where(and(eq(systemSettings.key, SETTING_KEY), sql`${systemSettings.value}->>'encryptedPrivateKey' = ${old.encryptedPrivateKey}`))
    .returning({ key: systemSettings.key });
  if (swapped.length) {
    await db.delete(pushSubscriptions);
    console.warn("[push] stored VAPID keys can't be decrypted (APP_ENCRYPTION_KEY changed?): generated a new pair; turn push on again on each device");
  }
  const now = await readStored();
  if (!now) throw new Error("Could not persist VAPID keys.");
  return now;
}

export async function getVapidConfig(): Promise<VapidConfig> {
  if (globalThis.__wyvernVapid) return globalThis.__wyvernVapid;
  const subject = vapidSubject();
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) {
    globalThis.__wyvernVapid = { publicKey: envPublic, privateKey: envPrivate, subject, source: "env" };
    return globalThis.__wyvernVapid;
  }
  let stored = await readStored();
  if (!stored) {
    const keys = generateVAPIDKeys();
    await db
      .insert(systemSettings)
      .values({
        key: SETTING_KEY,
        value: { publicKey: keys.publicKey, encryptedPrivateKey: encryptString(keys.privateKey, AAD), createdAt: new Date().toISOString() },
      })
      .onConflictDoNothing();
    // Re-read so a concurrent first launch converges on one pair.
    stored = await readStored();
    if (!stored) throw new Error("Could not persist VAPID keys.");
    console.log("[push] generated and stored a new VAPID key pair");
  }
  let privateKey: string;
  try {
    privateKey = decryptString(stored.encryptedPrivateKey, AAD);
  } catch {
    stored = await replaceUnreadable(stored);
    privateKey = decryptString(stored.encryptedPrivateKey, AAD);
  }
  globalThis.__wyvernVapid = {
    publicKey: stored.publicKey,
    privateKey,
    subject,
    source: "generated",
  };
  return globalThis.__wyvernVapid;
}

/** Called at startup so the key pair exists before the first browser asks for it. */
export async function ensureVapidKeys(): Promise<void> {
  try {
    await getVapidConfig();
  } catch (err) {
    console.error("[push] VAPID key setup failed — Web Push is unavailable", loggableError(err));
  }
}
