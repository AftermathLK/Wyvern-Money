"use server";

import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getHousehold, requireConnectionAccess, requireRole, requireSession, type AuthContext } from "@/lib/auth/dal";
import { decryptJson, encryptJson, getEncryptionKey } from "@/lib/crypto";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { allowLockedChanges, setActor } from "@/lib/db/actor";
import { accounts, connections, providerIdEnum, users, type ProviderId } from "@/lib/db/schema";
import { knownPlaidLinks } from "@/lib/data/accounts";
import { handOverGroupsOf, lockAccountGroups } from "@/lib/finance/merge";
import { lockAccountRows } from "@/lib/finance/row-locks";
import { releasePartners } from "@/lib/finance/transfers";
import { plainIssue } from "@/lib/plain-issue";
import { ClaimedTokens } from "@/lib/providers/claimed-tokens";
import { connectionCredentialsAad, deleteProviderConfig, resolveProviderConfig, saveProviderConfig } from "@/lib/providers/config";
import { keyHolderOf, requireKeyHolder } from "@/lib/providers/key-holder";
import { PROVIDER_META } from "@/lib/providers/meta";
import {
  createPlaidLinkToken,
  exchangePlaidPublicToken,
  plaidConfigSchema,
  plaidCredentialsSchema,
  removePlaidItem,
} from "@/lib/providers/plaid";
import { getAdapter } from "@/lib/providers/registry";
import { claimSimplefinSetupToken } from "@/lib/providers/simplefin";
import { createSnaptradePortalLink, snaptradeConfigSchema, snaptradeCredentialsSchema } from "@/lib/providers/snaptrade";
import { runConnectionSync } from "@/lib/providers/sync-engine";
import { summaryView } from "@/lib/providers/sync-view";
import { ProviderError } from "@/lib/providers/types";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

/** Provider errors are written for users (no secrets), so surface their message. */
async function providerCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ProviderError) throw new UserFacingError(err.message);
    throw err;
  }
}

function done() {
  revalidatePath("/accounts");
  revalidatePath("/transactions");
}

const claimedTokens = new ClaimedTokens();

async function createConnection(
  auth: AuthContext,
  values: {
    provider: ProviderId;
    displayName: string;
    institutionId?: string | null;
    institutionName?: string | null;
    environment?: string | null;
    credentials: Record<string, unknown>;
    settings?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  },
) {
  const id = randomUUID();
  await db.insert(connections).values({
    id,
    householdId: auth.user.householdId,
    userId: auth.user.id,
    provider: values.provider,
    displayName: values.displayName,
    institutionId: values.institutionId ?? null,
    institutionName: values.institutionName ?? null,
    environment: values.environment ?? null,
    encryptedCredentials: encryptJson(values.credentials, connectionCredentialsAad(id)),
    settings: values.settings ?? {},
    metadata: values.metadata ?? {},
    status: "active",
  });
  return id;
}

// ---------------------------------------------------------------------------------------------
// Household provider configuration (owner/admin). Secrets are write-only from the browser.
// ---------------------------------------------------------------------------------------------

const providerSchema = z.enum(providerIdEnum.enumValues);

export async function saveProviderConfigAction(input: { provider: string; values: Record<string, string>; keyHolderUserId?: string }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const provider = providerSchema.parse(input.provider);
    const meta = PROVIDER_META[provider];
    if (!meta.configFields.length) throw new UserFacingError(`${meta.name} has no household settings.`);
    const values = z.record(z.string(), z.string().max(20_000)).parse(input.values);
    const current = await resolveProviderConfig(auth.user.householdId, provider);
    if (current.source === "env") {
      throw new UserFacingError(`${meta.name} is configured by environment variables, which take precedence.`);
    }
    const merged: Record<string, unknown> = {};
    for (const f of meta.configFields) {
      const v = values[f.key]?.trim() ?? "";
      // Blank secret = keep the stored one (secrets are never sent to the browser to be re-submitted).
      if (f.secret && !v && current.config?.[f.key]) merged[f.key] = current.config[f.key];
      else if (v) merged[f.key] = v;
    }
    const adapter = getAdapter(provider);
    const parsed = adapter.configSchema ? adapter.configSchema.safeParse(merged) : { success: true as const, data: merged };
    if (!parsed.success) throw new UserFacingError(parsed.error.issues[0] ? plainIssue(parsed.error.issues[0]) : "Invalid settings.");
    const check = await adapter.validateConfig(parsed.data);
    if (!check.ok) throw new UserFacingError(check.error);
    // Whose keys they are is said when the key itself is typed, and stays with it: saving the form again without the key can't
    // hand somebody's brokerages to another person.
    let holder: string | null = null;
    if (meta.personalKeys) {
      const typed = meta.configFields.some((f) => f.secret && values[f.key]?.trim());
      holder = typed ? z.uuid().parse(input.keyHolderUserId ?? auth.user.id) : await keyHolderOf(auth.user.householdId, provider);
      const person = holder ? await db.query.users.findFirst({ where: and(eq(users.id, holder), eq(users.householdId, auth.user.householdId)) }) : null;
      if (typed && !person?.isActive) throw new UserFacingError("Choose whose keys these are.");
    }
    await saveProviderConfig(auth.user.householdId, provider, parsed.data as Record<string, unknown>, auth.user.id, holder);
    done();
    return { warnings: check.warnings ?? [] };
  });
}

export async function deleteProviderConfigAction(input: { provider: string }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const provider = providerSchema.parse(input.provider);
    await deleteProviderConfig(auth.user.householdId, provider);
    done();
    return null;
  });
}

// ---------------------------------------------------------------------------------------------
// Plaid Link
// ---------------------------------------------------------------------------------------------

async function plaidConfigFor(auth: AuthContext) {
  const { config } = await resolveProviderConfig(auth.user.householdId, "plaid");
  if (!config) throw new UserFacingError("Plaid isn't configured yet. An owner or admin can add keys on this page.");
  return plaidConfigSchema.parse(config);
}

/** Link token for a new Item, or update mode (re-auth) when `connectionId` is given. */
export async function preparePlaidLinkAction(input: { connectionId?: string | null } = {}) {
  return runAction(async () => {
    const auth = await requireSession();
    const config = await plaidConfigFor(auth);
    let accessToken: string | undefined;
    if (input.connectionId) {
      const { connection } = await requireConnectionAccess(auth, z.uuid().parse(input.connectionId), "owner");
      if (connection.provider !== "plaid" || !connection.encryptedCredentials) throw new UserFacingError("Not a Plaid connection.");
      accessToken = plaidCredentialsSchema.parse(
        decryptJson(connection.encryptedCredentials, connectionCredentialsAad(connection.id)),
      ).accessToken;
    }
    const linkToken = await providerCall(() => createPlaidLinkToken(config, { clientUserId: auth.user.id, accessToken }));
    const productionItems = (await knownPlaidLinks(auth)).filter((c) => c.environment === "production").length;
    return { linkToken, environment: config.environment, productionItems };
  });
}

const plaidSuccessSchema = z.object({
  publicToken: z.string().min(1).max(500),
  institutionId: z.string().max(100).nullable().optional(),
  institutionName: z.string().max(200).nullable().optional(),
  confirmDuplicate: z.boolean().optional(),
});

/**
 * Link onSuccess. Duplicate-institution guard: if the person linked the institution before, or can see an account of someone's
 * link to it, ask first (duplicate Items are billed separately and double-count balances). A link they can't see any
 * account of isn't mentioned: the dialog before Plaid opens asks everyone to check with the others instead.
 */
export async function completePlaidLinkAction(input: z.input<typeof plaidSuccessSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = plaidSuccessSchema.parse(input);
    const config = await plaidConfigFor(auth);
    if (d.institutionId && !d.confirmDuplicate) {
      const dupes = (await knownPlaidLinks(auth)).filter((c) => c.institutionId === d.institutionId);
      if (dupes.length) {
        const mine = dupes.some((x) => x.userId === auth.user.id);
        return {
          status: "duplicate" as const,
          message: mine
            ? `You already linked ${d.institutionName ?? "this institution"}.`
            : `${d.institutionName ?? "This institution"} is already linked by another household member.`,
        };
      }
    }
    const creds = await providerCall(() => exchangePlaidPublicToken(config, d.publicToken));
    const connectionId = await createConnection(auth, {
      provider: "plaid",
      displayName: d.institutionName || "Plaid connection",
      institutionId: d.institutionId ?? null,
      institutionName: d.institutionName ?? null,
      environment: config.environment,
      credentials: creds,
      metadata: { itemId: creds.itemId },
    });
    const summary = await runConnectionSync(connectionId, { trigger: "initial", userId: auth.user.id });
    done();
    return { status: "connected" as const, connectionId, summary: summaryView(summary) };
  });
}

/** User declined a duplicate: exchange and immediately remove the Item so nothing is orphaned. */
export async function discardPlaidLinkAction(input: { publicToken: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const publicToken = z.string().min(1).max(500).parse(input.publicToken);
    const config = await plaidConfigFor(auth);
    const creds = await providerCall(() => exchangePlaidPublicToken(config, publicToken));
    await removePlaidItem(config, creds);
    return null;
  });
}

// ---------------------------------------------------------------------------------------------
// SimpleFIN, SnapTrade
// ---------------------------------------------------------------------------------------------

export async function connectSimplefinAction(input: { setupToken: string; displayName?: string; includePending?: boolean }, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const d = z
      .object({
        setupToken: z.string().trim().min(10, "Paste the setup token from SimpleFIN Bridge").max(2000),
        displayName: z.string().trim().max(80).optional(),
        includePending: z.boolean().optional(),
      })
      .parse(input);
    // The token works once: without a key to store its answer with, it isn't spent, and a failed save keeps the answer for the next try.
    getEncryptionKey();
    const accessUrl = await providerCall(() => claimedTokens.claim(auth.user.id, d.setupToken, () => claimSimplefinSetupToken(d.setupToken)));
    const connectionId = await createConnection(auth, {
      provider: "simplefin",
      displayName: d.displayName || "SimpleFIN Bridge",
      institutionName: "SimpleFIN",
      credentials: { accessUrl },
      settings: { includePending: !!d.includePending },
    });
    claimedTokens.saved(auth.user.id, d.setupToken);
    const summary = await runConnectionSync(connectionId, { trigger: "initial", userId: auth.user.id });
    done();
    return { connectionId, summary: summaryView(summary) };
  });
}

/**
 * SnapTrade: creates (or reuses) the caller's SnapTrade connection. Personal API keys need no user
 * id/secret, and only the person they belong to connects with them (`requireKeyHolder`); commercial keys need a registered user's pair. Without `portal`, it imports right away
 * (brokerages already linked at SnapTrade come straight in) and adds a Connection Portal URL only
 * when nothing is linked yet; with `portal`, it skips the sync and returns the portal URL.
 */
export async function connectSnaptradeAction(input: { userId?: string; userSecret?: string; portal?: boolean } = {}) {
  return runAction(async () => {
    const auth = await requireSession();
    const creds = snaptradeCredentialsSchema.parse({
      userId: input.userId?.trim() || undefined,
      userSecret: input.userSecret?.trim() || undefined,
    });
    if (!!creds.userId !== !!creds.userSecret) throw new UserFacingError("Provide both the SnapTrade user ID and secret, or neither.");
    const { config } = await resolveProviderConfig(auth.user.householdId, "snaptrade");
    if (!config) throw new UserFacingError("SnapTrade isn't configured yet. An owner or admin can add keys on this page.");
    const snapConfig = snaptradeConfigSchema.parse(config);

    let connection = await db.query.connections.findFirst({
      where: and(
        eq(connections.householdId, auth.user.householdId),
        eq(connections.userId, auth.user.id),
        eq(connections.provider, "snaptrade"),
      ),
    });
    const saved = connection?.encryptedCredentials
      ? snaptradeCredentialsSchema.parse(decryptJson(connection.encryptedCredentials, connectionCredentialsAad(connection.id)))
      : {};
    // Before anything is stored or asked of SnapTrade, the portal included: with someone's own keys it would open theirs.
    await providerCall(() =>
      requireKeyHolder({ householdId: auth.user.householdId, provider: "snaptrade", userId: auth.user.id, credentials: creds.userId ? creds : saved }),
    );
    let connectionId: string;
    const isNew = !connection;
    if (connection) {
      connectionId = connection.id;
      if (creds.userId) {
        await db
          .update(connections)
          .set({ encryptedCredentials: encryptJson(creds, connectionCredentialsAad(connection.id)), updatedAt: new Date() })
          .where(eq(connections.id, connection.id));
      }
    } else {
      connectionId = await createConnection(auth, {
        provider: "snaptrade",
        displayName: "SnapTrade brokerages",
        institutionName: "SnapTrade",
        credentials: creds,
      });
      connection = await db.query.connections.findFirst({ where: eq(connections.id, connectionId) });
    }
    const stored = connection?.encryptedCredentials
      ? snaptradeCredentialsSchema.parse(decryptJson(connection.encryptedCredentials, connectionCredentialsAad(connectionId)))
      : creds;
    const portalLink = () => providerCall(() => createSnaptradePortalLink(snapConfig, creds.userId ? creds : stored));
    if (input.portal) {
      const portalUrl = await portalLink();
      done();
      return { connectionId, portalUrl, summary: null };
    }
    const summary = await runConnectionSync(connectionId, { trigger: isNew ? "initial" : "manual", userId: auth.user.id });
    // Nothing linked at SnapTrade yet: hand over the portal to link a brokerage. (A failed sync is
    // reported as is: the portal can't fix bad keys.)
    const portalUrl = summary.accounts === 0 && summary.status !== "error" ? await portalLink() : null;
    done();
    return { connectionId, portalUrl, summary: summaryView(summary) };
  });
}

// ---------------------------------------------------------------------------------------------
// Connection lifecycle
// ---------------------------------------------------------------------------------------------

/** Sync Now. Editors of any account in the connection may trigger it. */
export async function syncConnectionAction(input: { connectionId: string; fullResync?: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ connectionId: z.uuid(), fullResync: z.boolean().optional() }).parse(input);
    const { connection } = await requireConnectionAccess(auth, d.connectionId, d.fullResync ? "owner" : "editor");
    const summary = await runConnectionSync(connection.id, {
      trigger: "manual",
      userId: auth.user.id,
      fullResync: !!d.fullResync,
    });
    done();
    return summaryView(summary, connection.userId === auth.user.id);
  });
}

export async function updateConnectionSettingsAction(input: {
  connectionId: string;
  displayName?: string;
  includePending?: boolean;
  scheduledSyncEnabled?: boolean;
}) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z
      .object({
        connectionId: z.uuid(),
        displayName: z.string().trim().min(1).max(80).optional(),
        includePending: z.boolean().optional(),
        scheduledSyncEnabled: z.boolean().optional(),
      })
      .parse(input);
    const { connection } = await requireConnectionAccess(auth, d.connectionId, "owner");
    const settings = { ...(connection.settings ?? {}) };
    if (d.includePending !== undefined) settings.includePending = d.includePending;
    if (d.scheduledSyncEnabled !== undefined) settings.scheduledSyncEnabled = d.scheduledSyncEnabled;
    await db
      .update(connections)
      .set({ settings, ...(d.displayName ? { displayName: d.displayName } : {}), updatedAt: new Date() })
      .where(eq(connections.id, connection.id));
    done();
    return null;
  });
}

/**
 * Owner-only. Removes the connection and (cascade) its accounts and transactions. A merged group shown
 * through one of its accounts is first handed to the group's feed in another connection.
 */
export async function deleteConnectionAction(input: { connectionId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { connection } = await requireConnectionAccess(auth, z.uuid().parse(input.connectionId), "owner");
    if (connection.provider === "plaid" && connection.encryptedCredentials) {
      try {
        const { config } = await resolveProviderConfig(auth.user.householdId, "plaid");
        if (config) {
          const creds = plaidCredentialsSchema.parse(
            decryptJson(connection.encryptedCredentials, connectionCredentialsAad(connection.id)),
          );
          await removePlaidItem(plaidConfigSchema.parse(config), creds);
        }
      } catch {
        /* best effort: still remove locally */
      }
    }
    const household = await getHousehold(auth.user.householdId);
    await db.transaction(async (tx) => {
      await lockAccountGroups(tx, auth.user.householdId);
      await setActor(tx, "merge", auth.user.id);
      const own = await tx.select({ id: accounts.id, into: accounts.mergedIntoId }).from(accounts).where(eq(accounts.connectionId, connection.id));
      await lockAccountRows(tx, own.flatMap((a) => (a.into ? [a.id, a.into] : [a.id])));
      await handOverGroupsOf(tx, auth.user.householdId, connection.id, todayISO(household.timezone));
      // Deliberate: the accounts it leaves behind go with their locked statements.
      await allowLockedChanges(tx);
      await releasePartners(tx, sql`select t.id from transactions t join accounts a on a.id = t.account_id where a.connection_id = ${connection.id}::uuid`);
      await tx.delete(connections).where(eq(connections.id, connection.id));
    });
    done();
    return null;
  });
}

// Re-exported for typing in client components.
export type { ProviderId };
