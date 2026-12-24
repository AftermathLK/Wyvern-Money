import {
  Configuration,
  CountryCode,
  PlaidApi,
  PlaidEnvironments,
  Products,
  type AccountBase,
  type Holding,
  type Security,
  type Transaction,
} from "plaid/legacy";
import { z } from "zod";
import type { AccountClass, SecurityType } from "@/lib/db/schema/enums";
import { decimalToCents, toDecimal6 } from "@/lib/money";
import {
  ProviderError,
  type ConnectionContext,
  type NormalizedAccount,
  type NormalizedHolding,
  type NormalizedTransaction,
  type ProviderAdapter,
  type SyncOptions,
  type SyncResult,
  type ValidationResult,
} from "../types";
import { plaidBalanceCents } from "./balance";

const csv = (v: unknown) =>
  typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : Array.isArray(v) ? v : undefined;

export const plaidConfigSchema = z.object({
  clientId: z.string().trim().min(1, "Client ID is required"),
  secret: z.string().trim().min(1, "Secret is required"),
  environment: z.enum(["sandbox", "production"]).default("sandbox"),
  products: z.preprocess(csv, z.array(z.string()).default(["transactions"])),
  optionalProducts: z.preprocess(csv, z.array(z.string()).default(["investments", "liabilities"])),
  countryCodes: z.preprocess(csv, z.array(z.string()).default(["US"])),
  redirectUri: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type PlaidConfig = z.infer<typeof plaidConfigSchema>;

export const plaidCredentialsSchema = z.object({ accessToken: z.string().min(1), itemId: z.string().min(1) });
export type PlaidCredentials = z.infer<typeof plaidCredentialsSchema>;

export function plaidClient(config: PlaidConfig): PlaidApi {
  return new PlaidApi(
    new Configuration({
      basePath: PlaidEnvironments[config.environment],
      baseOptions: {
        headers: {
          "PLAID-CLIENT-ID": config.clientId,
          "PLAID-SECRET": config.secret,
          "Plaid-Version": "2020-09-14",
        },
        timeout: 60_000,
      },
    }),
  );
}

interface PlaidErrorBody {
  error_code?: string;
  error_message?: string;
  error_type?: string;
  display_message?: string | null;
}

function plaidErrorBody(err: unknown): PlaidErrorBody | null {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  return data && typeof data === "object" ? (data as PlaidErrorBody) : null;
}

export function toProviderError(err: unknown): ProviderError {
  const body = plaidErrorBody(err);
  if (!body) return new ProviderError((err as Error)?.message ?? "Plaid request failed", "network");
  const message = body.display_message || body.error_message || body.error_code || "Plaid error";
  const code = body.error_code ?? "";
  if (["ITEM_LOGIN_REQUIRED", "PENDING_EXPIRATION", "ACCESS_NOT_GRANTED", "INVALID_ACCESS_TOKEN"].includes(code)) {
    return new ProviderError(`${message} (${code})`, "auth", true);
  }
  if (code === "RATE_LIMIT_EXCEEDED") return new ProviderError(message, "rate_limit");
  if (body.error_type === "INVALID_INPUT" && /client_id|secret/i.test(message)) return new ProviderError(message, "config");
  return new ProviderError(`${message}${code ? ` (${code})` : ""}`, "provider");
}

const RETIREMENT_SUBTYPES = new Set([
  "401a", "401k", "403b", "457b", "ira", "roth", "roth 401k", "sep ira", "simple ira", "sarsep", "keogh",
  "pension", "retirement", "tsp", "thrift savings plan", "lif", "lira", "lrif", "lrsp", "prif", "rlif", "rrif",
  "rrsp", "non-taxable brokerage account",
]);

export function mapPlaidAccountClass(type: string, subtype: string | null | undefined): AccountClass {
  const st = (subtype ?? "").toLowerCase();
  switch (type) {
    case "depository":
      if (["savings", "money market", "cd", "hsa"].includes(st)) return "savings";
      if (st === "prepaid") return "cash";
      return "checking";
    case "credit":
      return "credit_card";
    case "loan":
      return "loan";
    case "investment":
    case "brokerage":
      return RETIREMENT_SUBTYPES.has(st) ? "retirement" : "investment";
    default:
      return "other_asset";
  }
}

const isLiability = (cls: AccountClass) => cls === "credit_card" || cls === "loan" || cls === "other_liability";
const cents = (v: number | null | undefined) => (v === null || v === undefined ? null : decimalToCents(v));

function normalizeAccount(a: AccountBase, institutionName: string | null): NormalizedAccount {
  const accountClass = mapPlaidAccountClass(String(a.type), a.subtype ? String(a.subtype) : null);
  const availableCents = cents(a.balances.available);
  const limitCents = cents(a.balances.limit);
  return {
    externalId: a.account_id,
    name: a.name,
    officialName: a.official_name ?? null,
    mask: a.mask ?? null,
    institutionName,
    accountClass,
    subtype: a.subtype ? String(a.subtype) : null,
    currency: a.balances.iso_currency_code ?? a.balances.unofficial_currency_code ?? "USD",
    currentBalanceCents: plaidBalanceCents({ currentCents: cents(a.balances.current), availableCents, limitCents }, isLiability(accountClass)),
    availableBalanceCents: availableCents,
    creditLimitCents: limitCents,
  };
}

function normalizeTransaction(t: Transaction): NormalizedTransaction {
  return {
    externalId: t.transaction_id,
    accountExternalId: t.account_id,
    date: t.date,
    authorizedDate: t.authorized_date ?? null,
    // Plaid: positive = money leaving the account. App: negative = outflow.
    amountCents: -decimalToCents(t.amount),
    currency: t.iso_currency_code ?? t.unofficial_currency_code ?? "USD",
    description: t.original_description || t.name,
    merchantName: t.merchant_name ?? null,
    pending: t.pending,
    providerCategory: t.personal_finance_category?.detailed ?? t.personal_finance_category?.primary ?? null,
    replacesExternalId: t.pending_transaction_id ?? null,
    raw: t,
  };
}

function mapSecurityType(type: string | null | undefined): SecurityType {
  switch ((type ?? "").toLowerCase()) {
    case "equity":
      return "equity";
    case "etf":
      return "etf";
    case "mutual fund":
      return "mutual_fund";
    case "fixed income":
      return "fixed_income";
    case "cryptocurrency":
      return "crypto";
    case "cash":
      return "cash";
    case "derivative":
      return "option";
    default:
      return "other";
  }
}

function normalizeHolding(h: Holding, sec: Security | undefined): NormalizedHolding {
  const ticker = sec?.ticker_symbol ?? null;
  return {
    accountExternalId: h.account_id,
    securityKey: ticker ?? h.security_id,
    ticker,
    name: sec?.name ?? ticker ?? "Unknown security",
    securityType: mapSecurityType(sec?.type),
    quantity: toDecimal6(h.quantity ?? 0),
    price: toDecimal6(h.institution_price ?? 0),
    marketValueCents: decimalToCents(h.institution_value ?? 0),
    costBasisCents: cents(h.cost_basis),
    currency: h.iso_currency_code ?? h.unofficial_currency_code ?? "USD",
    priceAsOf: h.institution_price_as_of ?? null,
    externalId: h.security_id,
    raw: { holding: h, security: sec },
  };
}

const SOFT_PRODUCT_ERRORS = new Set([
  "PRODUCTS_NOT_SUPPORTED",
  "PRODUCT_NOT_READY",
  "NO_INVESTMENT_ACCOUNTS",
  "NO_INVESTMENT_AUTH_ACCOUNTS",
  "NO_LIABILITY_ACCOUNTS",
  "ADDITIONAL_CONSENT_REQUIRED",
  "INVALID_PRODUCT",
]);

async function syncPlaid(
  ctx: ConnectionContext<PlaidCredentials, PlaidConfig>,
  options: SyncOptions,
): Promise<SyncResult> {
  const client = plaidClient(ctx.providerConfig);
  const access_token = ctx.credentials.accessToken;
  const warnings: string[] = [];

  try {
    const acctRes = await client.accountsGet({ access_token });
    const institutionName = (ctx.metadata.institutionName as string | undefined) ?? null;
    const accounts = acctRes.data.accounts.map((a) => normalizeAccount(a, institutionName));

    // Cursor-based incremental /transactions/sync. Restart the loop on mutation-during-pagination.
    const startCursor = options.fullResync ? undefined : (ctx.cursor ?? undefined);
    let added: Transaction[] = [];
    let modified: Transaction[] = [];
    let removed: string[] = [];
    let cursor = startCursor;
    for (let attempt = 0; attempt < 3; attempt++) {
      added = [];
      modified = [];
      removed = [];
      cursor = startCursor;
      try {
        let hasMore = true;
        let pages = 0;
        while (hasMore && pages++ < 200) {
          const res = await client.transactionsSync({ access_token, cursor, count: 500 });
          added = added.concat(res.data.added);
          modified = modified.concat(res.data.modified);
          removed = removed.concat(res.data.removed.map((r) => r.transaction_id).filter(Boolean) as string[]);
          hasMore = res.data.has_more;
          cursor = res.data.next_cursor;
        }
        break;
      } catch (err) {
        if (plaidErrorBody(err)?.error_code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" && attempt < 2) continue;
        throw err;
      }
    }

    const holdings: NormalizedHolding[] = [];
    const holdingsAuthoritativeFor: string[] = [];
    const hasInvestments = accounts.some((a) => a.accountClass === "investment" || a.accountClass === "retirement");
    if (hasInvestments) {
      try {
        const res = await client.investmentsHoldingsGet({ access_token });
        const secById = new Map(res.data.securities.map((s) => [s.security_id, s]));
        for (const h of res.data.holdings) holdings.push(normalizeHolding(h, secById.get(h.security_id)));
        for (const a of res.data.accounts) holdingsAuthoritativeFor.push(a.account_id);
      } catch (err) {
        const body = plaidErrorBody(err);
        if (body?.error_code && SOFT_PRODUCT_ERRORS.has(body.error_code)) {
          warnings.push(`Investments unavailable: ${body.error_code}`);
        } else throw err;
      }
    }

    const hasLiabilities = accounts.some((a) => a.accountClass === "credit_card" || a.accountClass === "loan");
    if (hasLiabilities) {
      try {
        const res = await client.liabilitiesGet({ access_token });
        const byAccount = new Map<string, Record<string, unknown>>();
        for (const c of res.data.liabilities.credit ?? []) {
          if (!c.account_id) continue;
          byAccount.set(c.account_id, {
            liability: "credit",
            aprs: c.aprs,
            lastStatementBalance: c.last_statement_balance,
            minimumPaymentAmount: c.minimum_payment_amount,
            nextPaymentDueDate: c.next_payment_due_date,
          });
        }
        for (const m of res.data.liabilities.mortgage ?? []) {
          byAccount.set(m.account_id, {
            liability: "mortgage",
            interestRate: m.interest_rate,
            nextMonthlyPayment: m.next_monthly_payment,
            nextPaymentDueDate: m.next_payment_due_date,
            maturityDate: m.maturity_date,
          });
        }
        for (const s of res.data.liabilities.student ?? []) {
          if (!s.account_id) continue;
          byAccount.set(s.account_id, {
            liability: "student",
            interestRatePercentage: s.interest_rate_percentage,
            minimumPaymentAmount: s.minimum_payment_amount,
            nextPaymentDueDate: s.next_payment_due_date,
          });
        }
        for (const acct of accounts) {
          const meta = byAccount.get(acct.externalId);
          if (meta) {
            acct.metadata = { ...acct.metadata, liability: meta };
            if (meta.liability === "mortgage") acct.subtype = "mortgage";
          }
        }
      } catch (err) {
        const body = plaidErrorBody(err);
        if (body?.error_code && SOFT_PRODUCT_ERRORS.has(body.error_code)) {
          warnings.push(`Liabilities unavailable: ${body.error_code}`);
        } else throw err;
      }
    }

    return {
      accounts,
      transactions: [...added, ...modified].map(normalizeTransaction),
      removedTransactionExternalIds: removed,
      holdings,
      holdingsAuthoritativeFor,
      nextCursor: cursor ?? null,
      warnings,
      institution: { id: acctRes.data.item.institution_id ?? null },
    };
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw toProviderError(err);
  }
}

export const plaidAdapter: ProviderAdapter<PlaidConfig, PlaidCredentials> = {
  providerId: "plaid",
  configSchema: plaidConfigSchema,
  credentialsSchema: plaidCredentialsSchema,
  async validateConfig(config: unknown): Promise<ValidationResult> {
    const parsed = plaidConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid Plaid config" };
    try {
      await plaidClient(parsed.data).institutionsGet({
        count: 1,
        offset: 0,
        country_codes: parsed.data.countryCodes as CountryCode[],
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: toProviderError(err).message };
    }
  },
  syncConnection: syncPlaid,
};

// ---- Link flow helpers (used by server actions; never exposed to the browser directly) -------

export async function createPlaidLinkToken(
  config: PlaidConfig,
  opts: { clientUserId: string; accessToken?: string },
): Promise<string> {
  try {
    const res = await plaidClient(config).linkTokenCreate({
      user: { client_user_id: opts.clientUserId },
      client_name: "Wyvern Money",
      language: "en",
      country_codes: config.countryCodes as CountryCode[],
      ...(opts.accessToken
        ? { access_token: opts.accessToken }
        : {
            products: config.products as Products[],
            optional_products: config.optionalProducts.filter((p) => !config.products.includes(p)) as Products[],
          }),
      ...(config.redirectUri ? { redirect_uri: config.redirectUri } : {}),
      transactions: opts.accessToken ? undefined : { days_requested: 730 },
    });
    return res.data.link_token;
  } catch (err) {
    throw toProviderError(err);
  }
}

export async function exchangePlaidPublicToken(config: PlaidConfig, publicToken: string): Promise<PlaidCredentials> {
  try {
    const res = await plaidClient(config).itemPublicTokenExchange({ public_token: publicToken });
    return { accessToken: res.data.access_token, itemId: res.data.item_id };
  } catch (err) {
    throw toProviderError(err);
  }
}

export async function removePlaidItem(config: PlaidConfig, credentials: PlaidCredentials): Promise<void> {
  try {
    await plaidClient(config).itemRemove({ access_token: credentials.accessToken });
  } catch {
    /* best effort */
  }
}
