/**
 * The ONLY contract between provider plugins and the rest of Wyvern Money.
 * Adapters convert provider payloads into these normalized shapes using the app sign convention:
 *   - transaction amountCents: negative = money out of the account, positive = money in
 *   - account currentBalanceCents: assets positive, liabilities (cards/loans) negative
 * The sync engine then applies the per-account `invert_sign` override.
 */
import type { z } from "zod";
import type { AccountClass, ProviderId, SecurityType, SyncTrigger } from "@/lib/db/schema/enums";
import type { ConnectionSettings } from "@/lib/db/schema/types";

export type { ProviderId };

export interface NormalizedAccount {
  externalId: string;
  name: string;
  officialName?: string | null;
  mask?: string | null;
  institutionName?: string | null;
  accountClass: AccountClass;
  subtype?: string | null;
  currency: string;
  /** Null: the provider has none for it now. The last known one stays, with its time. */
  currentBalanceCents: number | null;
  availableBalanceCents?: number | null;
  creditLimitCents?: number | null;
  /** When the institution last refreshed this balance (ISO timestamp); omitted = now. */
  balanceAsOf?: string | null;
  metadata?: Record<string, unknown>;
}

export interface NormalizedTransaction {
  externalId: string;
  accountExternalId: string;
  /** Posted (or pending) date, YYYY-MM-DD */
  date: string;
  authorizedDate?: string | null;
  amountCents: number;
  currency: string;
  /** Original bank description. */
  description: string;
  /** Provider-cleaned merchant name when available. */
  merchantName?: string | null;
  pending: boolean;
  providerCategory?: string | null;
  /** External id of a pending transaction this posted one replaces (user edits are carried over). */
  replacesExternalId?: string | null;
  raw: unknown;
}

export interface NormalizedHolding {
  accountExternalId: string;
  /** Stable key: ticker, else provider security id. */
  securityKey: string;
  ticker?: string | null;
  name?: string | null;
  securityType: SecurityType;
  /** Decimal strings (numeric(18,6)). */
  quantity: string;
  price: string;
  marketValueCents: number;
  costBasisCents?: number | null;
  currency: string;
  priceAsOf?: string | null;
  externalId?: string | null;
  raw: unknown;
}

export interface SyncResult {
  accounts: NormalizedAccount[];
  transactions: NormalizedTransaction[];
  holdings: NormalizedHolding[];
  /** Accounts whose holdings list in this result is complete (missing holdings get removed). */
  holdingsAuthoritativeFor?: string[];
  removedTransactionExternalIds?: string[];
  /**
   * Accounts for which every pending charge there is was listed, with everything posted since the oldest one stored
   * (`KnownAccount.pendingSince`): one stored that isn't listed has posted under another id or was cancelled (`pending.ts`).
   * For a provider that never says so itself.
   */
  pendingListedFor?: string[];
  warnings: string[];
  /** undefined = leave cursor unchanged. */
  nextCursor?: string | null;
  /** Rotated/updated credentials to re-encrypt and store. */
  updatedCredentials?: Record<string, unknown>;
  institution?: { id?: string | null; name?: string | null };
  /** Requests consumed against a provider quota (SimpleFIN). */
  requestsUsed?: number;
}

export interface KnownAccount {
  externalId: string;
  accountClass: AccountClass;
  currentBalanceCents: number;
  name: string;
  /** What earlier syncs stored (`NormalizedAccount.metadata`), such as how far its transactions are complete. */
  metadata: Record<string, unknown> | null;
  /** The day of the oldest charge of this account stored as pending; null when there is none. */
  pendingSince: string | null;
}

export interface ConnectionContext<TCreds = unknown, TConfig = unknown> {
  connectionId: string;
  householdId: string;
  userId: string;
  /** Household IANA timezone (for epoch -> date conversion). */
  timezone: string;
  credentials: TCreds;
  providerConfig: TConfig;
  cursor: string | null;
  lastSuccessAt: Date | null;
  environment: string | null;
  settings: ConnectionSettings;
  metadata: Record<string, unknown>;
  rateLimit: { date: string | null; count: number };
  knownAccounts: KnownAccount[];
}

export interface SyncOptions {
  trigger: SyncTrigger;
  fullResync?: boolean;
  /** Household-local today (YYYY-MM-DD). */
  today: string;
}

export type ValidationResult = { ok: true; warnings?: string[] } | { ok: false; error: string };

export type ProviderErrorCode = "auth" | "rate_limit" | "config" | "network" | "provider";

export class ProviderError extends Error {
  /** Requests consumed against a provider quota before the failure (SimpleFIN). */
  requestsUsed = 0;
  constructor(
    message: string,
    public readonly code: ProviderErrorCode = "provider",
    public readonly reauthRequired = false,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface ProviderAdapter<TConfig = unknown, TCreds = unknown> {
  providerId: ProviderId;
  /** Household-level config (client ids, secrets). `null` = provider needs none. */
  configSchema: z.ZodType<TConfig> | null;
  /** Per-connection encrypted credentials. */
  credentialsSchema: z.ZodType<TCreds>;
  validateConfig(config: unknown): Promise<ValidationResult>;
  /**
   * With these credentials, the household's keys open the accounts of the one person they belong to (a personal API key): only that
   * person may connect (`key-holder.ts`). Left out when every connection has credentials of its own.
   */
  opensHoldersAccounts?(credentials: TCreds): boolean;
  syncConnection(ctx: ConnectionContext<TCreds, TConfig>, options: SyncOptions): Promise<SyncResult>;
}

export const emptySyncResult = (): SyncResult => ({ accounts: [], transactions: [], holdings: [], warnings: [] });
