import type { ProviderId } from "@/lib/db/schema/enums";
import { demoAdapter } from "./demo";
import { manualAdapter } from "./manual";
import { plaidAdapter } from "./plaid";
import { simplefinAdapter } from "./simplefin";
import { snaptradeAdapter } from "./snaptrade";
import { tellerAdapter } from "./teller";
import type { ProviderAdapter } from "./types";

/** providerId -> adapter. The sync engine is the only consumer. */
const REGISTRY: Record<ProviderId, ProviderAdapter<unknown, unknown>> = {
  plaid: plaidAdapter as ProviderAdapter<unknown, unknown>,
  snaptrade: snaptradeAdapter as ProviderAdapter<unknown, unknown>,
  simplefin: simplefinAdapter as ProviderAdapter<unknown, unknown>,
  teller: tellerAdapter as ProviderAdapter<unknown, unknown>,
  manual: manualAdapter as ProviderAdapter<unknown, unknown>,
  demo: demoAdapter as ProviderAdapter<unknown, unknown>,
};

export function getAdapter(provider: ProviderId): ProviderAdapter<unknown, unknown> {
  const adapter = REGISTRY[provider];
  if (!adapter) throw new Error(`Unknown provider: ${provider}`);
  return adapter;
}
