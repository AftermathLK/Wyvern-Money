import { and, asc, eq } from "drizzle-orm";
import { decryptJson } from "@/lib/crypto";
import { db } from "@/lib/db";
import { connections, providerConfigs, users, type ProviderId } from "@/lib/db/schema";
import { connectionCredentialsAad, resolveProviderConfig } from "./config";
import { PROVIDER_META } from "./meta";
import { getAdapter } from "./registry";
import { ProviderError } from "./types";

/**
 * Whose own account at the provider the household's keys open (cron-safe). Some keys are one person's (SnapTrade's personal API
 * keys): any connection made with them reads that person's brokerages, so only their holder may have one. Keys for a whole
 * app (Plaid, SnapTrade's commercial ones) give each connection its own credentials and have no holder.
 */

/**
 * The holder of keys: the one named when they were saved. Keys saved before that was asked: whoever saved them if they connected with
 * them, else the first person who did, else whoever saved them.
 */
export function pickKeyHolder(k: { named: string | null; savedBy: string | null; connected: string[] }): string | null {
  if (k.named) return k.named;
  if (k.savedBy && k.connected.includes(k.savedBy)) return k.savedBy;
  return k.connected[0] ?? k.savedBy;
}

export async function keyHolderOf(householdId: string, provider: ProviderId): Promise<string | null> {
  const adapter = getAdapter(provider);
  if (!adapter.opensHoldersAccounts) return null;
  const { source } = await resolveProviderConfig(householdId, provider);
  let named: string | null = null;
  let savedBy: string | null = null;
  if (source === "env") {
    // Set on the server itself: the household's owner, unless someone else connected with them first.
    savedBy = (await db.query.users.findFirst({ where: and(eq(users.householdId, householdId), eq(users.role, "owner")), columns: { id: true } }))?.id ?? null;
  } else {
    const row = await db.query.providerConfigs.findFirst({
      where: and(eq(providerConfigs.householdId, householdId), eq(providerConfigs.provider, provider)),
      columns: { keyHolderUserId: true, updatedByUserId: true },
    });
    named = row?.keyHolderUserId ?? null;
    savedBy = row?.updatedByUserId ?? null;
  }
  if (named) return named;
  const linked = await db
    .select({ id: connections.id, userId: connections.userId, credentials: connections.encryptedCredentials })
    .from(connections)
    .where(and(eq(connections.householdId, householdId), eq(connections.provider, provider)))
    .orderBy(asc(connections.createdAt), asc(connections.id));
  const connected = linked.filter((c) => {
    try {
      const own = c.credentials ? decryptJson(c.credentials, connectionCredentialsAad(c.id)) : {};
      return adapter.opensHoldersAccounts!(adapter.credentialsSchema.parse(own));
    } catch {
      return false;
    }
  });
  return pickKeyHolder({ named, savedBy, connected: connected.map((c) => c.userId) });
}

/** Refuses a connection that would read somebody else's accounts through their keys (`syncing`: one that exists already, and may have). */
export async function requireKeyHolder(c: { householdId: string; provider: ProviderId; userId: string; credentials: unknown; syncing?: boolean }) {
  if (!getAdapter(c.provider).opensHoldersAccounts?.(c.credentials)) return;
  if ((await keyHolderOf(c.householdId, c.provider)) === c.userId) return;
  throw new ProviderError(
    `The ${PROVIDER_META[c.provider].name} keys saved here are another person's own, so only they can connect with them. ${
      c.syncing ? "Accounts this connection brought in before are copies: remove the connection to delete them." : "With commercial keys, enter the user ID and secret registered for you."
    }`,
    "config",
  );
}
