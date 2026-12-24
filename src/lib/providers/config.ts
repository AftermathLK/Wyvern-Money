import { and, eq } from "drizzle-orm";
import { decryptJson, encryptJson, maskSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { providerConfigs, type ProviderId } from "@/lib/db/schema";
import { PROVIDER_META } from "./meta";
import { plaidConfigSchema } from "./plaid";
import { snaptradeConfigSchema } from "./snaptrade";

/**
 * Provider configuration resolution: environment variables take precedence; otherwise the
 * household's AES-256-GCM encrypted `provider_configs` row. Decrypted values stay server-side.
 */

export const providerConfigAad = (householdId: string, provider: ProviderId) =>
  `provider_config:${householdId}:${provider}`;

export const connectionCredentialsAad = (connectionId: string) => `connection:${connectionId}`;

function envConfig(provider: ProviderId): Record<string, unknown> | null {
  const e = process.env;
  switch (provider) {
    case "plaid":
      if (!e.PLAID_CLIENT_ID || !e.PLAID_SECRET) return null;
      return plaidConfigSchema.parse({
        clientId: e.PLAID_CLIENT_ID,
        secret: e.PLAID_SECRET,
        environment: e.PLAID_ENV || "sandbox",
        products: e.PLAID_PRODUCTS || undefined,
        optionalProducts: e.PLAID_OPTIONAL_PRODUCTS || undefined,
        countryCodes: e.PLAID_COUNTRY_CODES || undefined,
        redirectUri: e.PLAID_REDIRECT_URI || undefined,
      });
    case "snaptrade":
      if (!e.SNAPTRADE_CLIENT_ID || !e.SNAPTRADE_CONSUMER_KEY) return null;
      return snaptradeConfigSchema.parse({ clientId: e.SNAPTRADE_CLIENT_ID, consumerKey: e.SNAPTRADE_CONSUMER_KEY });
    default:
      return null;
  }
}

export type ConfigSource = "env" | "db" | "none";

export async function resolveProviderConfig(
  householdId: string,
  provider: ProviderId,
): Promise<{ config: Record<string, unknown> | null; source: ConfigSource }> {
  const fromEnv = envConfig(provider);
  if (fromEnv) return { config: fromEnv, source: "env" };
  const row = await db.query.providerConfigs.findFirst({
    where: and(eq(providerConfigs.householdId, householdId), eq(providerConfigs.provider, provider)),
  });
  if (row?.enabled) {
    return { config: decryptJson<Record<string, unknown>>(row.encryptedConfig, providerConfigAad(householdId, provider)), source: "db" };
  }
  // Providers with no mandatory household config still work (SimpleFIN, Manual, Demo).
  return { config: null, source: "none" };
}

export async function saveProviderConfig(
  householdId: string,
  provider: ProviderId,
  config: Record<string, unknown>,
  userId: string,
  keyHolderUserId: string | null,
) {
  const encryptedConfig = encryptJson(config, providerConfigAad(householdId, provider));
  await db
    .insert(providerConfigs)
    .values({ householdId, provider, encryptedConfig, enabled: true, updatedByUserId: userId, keyHolderUserId })
    .onConflictDoUpdate({
      target: [providerConfigs.householdId, providerConfigs.provider],
      set: { encryptedConfig, enabled: true, updatedByUserId: userId, keyHolderUserId, updatedAt: new Date() },
    });
}

export async function deleteProviderConfig(householdId: string, provider: ProviderId) {
  await db
    .delete(providerConfigs)
    .where(and(eq(providerConfigs.householdId, householdId), eq(providerConfigs.provider, provider)));
}

export interface ProviderStatus {
  provider: ProviderId;
  source: ConfigSource;
  configured: boolean;
  environment: string | null;
  /** Non-secret field values + masked hints for secret fields (safe for the browser). */
  publicValues: Record<string, string>;
}

/** Browser-safe status for every provider card. */
export async function getProviderStatuses(householdId: string): Promise<Record<ProviderId, ProviderStatus>> {
  const out = {} as Record<ProviderId, ProviderStatus>;
  for (const provider of Object.keys(PROVIDER_META) as ProviderId[]) {
    const { config, source } = await resolveProviderConfig(householdId, provider);
    const meta = PROVIDER_META[provider];
    const publicValues: Record<string, string> = {};
    for (const f of meta.configFields) {
      const v = config?.[f.key];
      if (v === undefined || v === null || v === "") continue;
      const str = Array.isArray(v) ? v.join(",") : String(v);
      publicValues[f.key] = f.secret ? (maskSecret(str) ?? "") : str;
    }
    const configured = meta.requiresHouseholdConfig ? !!config : true;
    out[provider] = {
      provider,
      source,
      configured,
      environment: (config?.environment as string | undefined) ?? null,
      publicValues,
    };
  }
  return out;
}
