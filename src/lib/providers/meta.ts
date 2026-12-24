/** Client-safe provider metadata for UI cards and config forms (no SDK imports here). */
import type { ProviderId } from "@/lib/db/schema/enums";

export interface ProviderField {
  key: string;
  label: string;
  type: "text" | "password" | "select" | "textarea";
  options?: { value: string; label: string }[];
  required?: boolean;
  placeholder?: string;
  help?: string;
  envVar?: string;
  /** Secret fields are never sent back to the browser. */
  secret?: boolean;
}

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  tagline: string;
  docsUrl?: string;
  capabilities: string[];
  /** Needs household-level credentials before anyone can connect. */
  requiresHouseholdConfig: boolean;
  configFields: ProviderField[];
  /** The keys may be one person's own (a personal API key): saving them asks whose (`key-holder.ts`). */
  personalKeys?: boolean;
}

export const PROVIDER_META: Record<ProviderId, ProviderMeta> = {
  plaid: {
    id: "plaid",
    name: "Plaid",
    tagline: "Banks, cards, loans & investments via Plaid Link",
    docsUrl: "https://plaid.com/docs/",
    capabilities: ["Transactions", "Balances", "Investments", "Liabilities"],
    requiresHouseholdConfig: true,
    configFields: [
      { key: "clientId", label: "Client ID", type: "text", required: true, envVar: "PLAID_CLIENT_ID" },
      { key: "secret", label: "Secret", type: "password", required: true, secret: true, envVar: "PLAID_SECRET" },
      {
        key: "environment",
        label: "Environment",
        type: "select",
        required: true,
        envVar: "PLAID_ENV",
        options: [
          { value: "sandbox", label: "Sandbox (test data)" },
          { value: "production", label: "Production (live banks)" },
        ],
      },
      { key: "products", label: "Products", type: "text", placeholder: "transactions", envVar: "PLAID_PRODUCTS" },
      {
        key: "optionalProducts",
        label: "Optional products",
        type: "text",
        placeholder: "investments,liabilities",
        envVar: "PLAID_OPTIONAL_PRODUCTS",
      },
      { key: "countryCodes", label: "Country codes", type: "text", placeholder: "US", envVar: "PLAID_COUNTRY_CODES" },
      { key: "redirectUri", label: "OAuth redirect URI", type: "text", placeholder: "https://money.example.com/accounts", envVar: "PLAID_REDIRECT_URI" },
    ],
  },
  snaptrade: {
    id: "snaptrade",
    name: "SnapTrade",
    tagline: "Brokerage accounts, positions & activity",
    docsUrl: "https://docs.snaptrade.com/",
    capabilities: ["Balances", "Holdings", "Investment activity"],
    requiresHouseholdConfig: true,
    configFields: [
      { key: "clientId", label: "Client ID", type: "text", required: true, envVar: "SNAPTRADE_CLIENT_ID" },
      { key: "consumerKey", label: "Consumer key", type: "password", required: true, secret: true, envVar: "SNAPTRADE_CONSUMER_KEY" },
    ],
    personalKeys: true,
  },
  simplefin: {
    id: "simplefin",
    name: "SimpleFIN Bridge",
    tagline: "Low-cost bank sync with a setup token",
    docsUrl: "https://beta-bridge.simplefin.org/",
    capabilities: ["Transactions", "Balances", "Holdings (v2)", "24 requests/day"],
    requiresHouseholdConfig: false,
    configFields: [],
  },
  // Retired: Teller shut down its API in July 2026. Kept so old connections still have a name.
  teller: {
    id: "teller",
    name: "Teller",
    tagline: "Shut down in July 2026: no longer available",
    capabilities: [],
    requiresHouseholdConfig: false,
    configFields: [],
  },
  manual: {
    id: "manual",
    name: "Manual",
    tagline: "Real estate, vehicles, cash & custom assets",
    capabilities: ["Balance updates", "Manual holdings", "Manual transactions"],
    requiresHouseholdConfig: false,
    configFields: [],
  },
  demo: {
    id: "demo",
    name: "Demo",
    tagline: "Synthetic data for Demo Mode",
    capabilities: ["Generated activity"],
    requiresHouseholdConfig: false,
    configFields: [],
  },
};

export const CONNECTABLE_PROVIDERS: ProviderId[] = ["plaid", "snaptrade", "simplefin", "manual"];
