import "server-only";
import { and, count, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { hasAccess, isAdmin, listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { AI_MAX_PER_RUN, aiKeyAad } from "@/lib/ai/categorizer";
import { decryptString, maskSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { aiSettings, merchantMemory, transactions } from "@/lib/db/schema";
import { MEMORY_CONFIRM_THRESHOLD } from "@/lib/finance/categorize";
import { countsInCashFlow } from "@/lib/finance/cash-flow";
import { isGenericMerchantKey } from "@/lib/finance/merchant";
import { getCategoryCatalog, labelsFor, type CategoryOption } from "./transactions";

/** Family memory and rules shape everyone's categorization: admins, or editors of a shared account. */
export async function canEditFamilyLearning(auth: AuthContext): Promise<boolean> {
  if (isAdmin(auth)) return true;
  const accounts = await listAccessibleAccounts(auth, "family");
  return accounts.some((a) => hasAccess(a.accessLevel, "editor"));
}

export interface MemoryView {
  id: string;
  merchantKey: string;
  cleanPayee: string | null;
  categoryId: string | null;
  scope: "family" | "personal";
  confidence: number;
  /** Auto-applies (explicitly approved, or confirmed often enough). */
  confirmed: boolean;
  source: "user" | "rule" | "ai" | "import";
  /** Its name says no merchant ("check"): kept from before those were left out, never applied. */
  tooGeneral: boolean;
  /** Transactions with this merchant among the ones the viewer can see. */
  visibleTransactions: number;
  updatedAt: Date;
  canEdit: boolean;
}

export interface AiSuggestionGroup {
  /** merchantKey, or `tx:<id>` for a row without one. */
  key: string;
  payee: string;
  categoryId: string;
  ids: string[];
  totalCents: number;
  sampleDescriptions: string[];
  latestDate: string;
}

export interface AiSettingsView {
  configured: boolean;
  enabled: boolean;
  baseUrl: string;
  model: string;
  temperature: string;
  maxBatchSize: number;
  autoCategorize: boolean;
  identifyCards: boolean;
  hasKey: boolean;
  keyHint: string | null;
  lastTestedAt: Date | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  /** Host the descriptions are sent to (shown to every member). */
  endpointHost: string | null;
}

export interface LearningPageData {
  memory: MemoryView[];
  suggestions: AiSuggestionGroup[];
  ai: AiSettingsView;
  canEditAi: boolean;
  canEditFamily: boolean;
  /** Uncategorized rows awaiting review on accounts the caller may edit (what "Categorize unreviewed" would look at). */
  aiCandidates: number;
  categoryOptions: CategoryOption[];
  categoryLabels: Record<string, string>;
  confirmThreshold: number;
  aiMaxPerRun: number;
}

function hostOf(url: string | null | undefined) {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export async function getAiSettingsView(householdId: string): Promise<AiSettingsView> {
  const row = await db.query.aiSettings.findFirst({ where: eq(aiSettings.householdId, householdId) });
  let keyHint: string | null = null;
  if (row?.encryptedApiKey) {
    try {
      keyHint = maskSecret(decryptString(row.encryptedApiKey, aiKeyAad(householdId)));
    } catch {
      keyHint = "unreadable — re-enter it";
    }
  }
  return {
    configured: !!(row?.baseUrl && row.model),
    enabled: row?.enabled ?? false,
    baseUrl: row?.baseUrl ?? "",
    model: row?.model ?? "",
    temperature: row?.temperature ?? "0",
    maxBatchSize: row?.maxBatchSize ?? 25,
    autoCategorize: row?.autoCategorize ?? false,
    identifyCards: row?.identifyCards ?? false,
    hasKey: !!row?.encryptedApiKey,
    keyHint,
    lastTestedAt: row?.lastTestedAt ?? null,
    lastTestOk: row?.lastTestOk ?? null,
    lastTestMessage: row?.lastTestMessage ?? null,
    endpointHost: hostOf(row?.baseUrl),
  };
}

export async function getLearningPageData(auth: AuthContext): Promise<LearningPageData> {
  const [accounts, catalog, ai, canEditFamily] = await Promise.all([
    listAccessibleAccounts(auth, "all", { includeArchived: false }),
    getCategoryCatalog(auth),
    getAiSettingsView(auth.user.householdId),
    canEditFamilyLearning(auth),
  ]);
  const accountIds = accounts.map((a) => a.id);
  // What waits for review or the AI: accounts the caller edits that count in cash flow.
  const editableIds = accounts.filter((a) => hasAccess(a.accessLevel, "editor") && countsInCashFlow(a)).map((a) => a.id);

  const memRows = await db
    .select()
    .from(merchantMemory)
    .where(
      and(
        eq(merchantMemory.householdId, auth.user.householdId),
        or(isNull(merchantMemory.ownerUserId), eq(merchantMemory.ownerUserId, auth.user.id)),
      ),
    )
    .orderBy(desc(merchantMemory.updatedAt))
    .limit(2000);

  const keys = [...new Set(memRows.map((m) => m.merchantKey))];
  const [counts, aiRows, [{ pending }]] = await Promise.all([
    keys.length && accountIds.length
      ? db
          .select({ key: transactions.merchantKey, n: count() })
          .from(transactions)
          .where(and(inArray(transactions.accountId, accountIds), inArray(transactions.merchantKey, keys)))
          .groupBy(transactions.merchantKey)
      : Promise.resolve([] as { key: string | null; n: number }[]),
    editableIds.length
      ? db
          .select({
            id: transactions.id,
            merchantKey: transactions.merchantKey,
            payee: transactions.payee,
            rawDescription: transactions.rawDescription,
            categoryId: transactions.categoryId,
            amountCents: transactions.amountCents,
            date: transactions.date,
          })
          .from(transactions)
          .where(
            and(
              inArray(transactions.accountId, editableIds),
              eq(transactions.categorizedBy, "ai"),
              eq(transactions.needsReview, true),
              sql`${transactions.categoryId} is not null`,
            ),
          )
          .orderBy(desc(transactions.date))
          .limit(1000)
      : Promise.resolve([]),
    editableIds.length
      ? db
          .select({ pending: count() })
          .from(transactions)
          .where(
            and(
              inArray(transactions.accountId, editableIds),
              isNull(transactions.categoryId),
              eq(transactions.needsReview, true),
              eq(transactions.isTransfer, false),
              eq(transactions.isExcluded, false),
              eq(transactions.isSplit, false),
            ),
          )
      : Promise.resolve([{ pending: 0 }]),
  ]);
  const countByKey = new Map(counts.map((c) => [c.key, Number(c.n)]));

  const groups = new Map<string, AiSuggestionGroup>();
  for (const r of aiRows) {
    const key = `${r.merchantKey ?? `tx:${r.id}`}|${r.categoryId}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key: r.merchantKey ?? `tx:${r.id}`,
        payee: r.payee,
        categoryId: r.categoryId!,
        ids: [],
        totalCents: 0,
        sampleDescriptions: [],
        latestDate: r.date,
      };
      groups.set(key, g);
    }
    g.ids.push(r.id);
    g.totalCents += r.amountCents;
    if (g.sampleDescriptions.length < 3 && !g.sampleDescriptions.includes(r.rawDescription)) g.sampleDescriptions.push(r.rawDescription);
  }

  return {
    memory: memRows.map((m) => ({
      id: m.id,
      merchantKey: m.merchantKey,
      cleanPayee: m.cleanPayee,
      categoryId: m.categoryId,
      scope: m.ownerUserId ? "personal" : "family",
      confidence: m.confidence,
      confirmed: m.isConfirmed || m.confidence >= MEMORY_CONFIRM_THRESHOLD,
      source: m.source,
      tooGeneral: isGenericMerchantKey(m.merchantKey),
      visibleTransactions: countByKey.get(m.merchantKey) ?? 0,
      updatedAt: m.updatedAt,
      canEdit: m.ownerUserId ? m.ownerUserId === auth.user.id : canEditFamily,
    })),
    suggestions: [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || b.latestDate.localeCompare(a.latestDate)),
    ai,
    canEditAi: isAdmin(auth),
    canEditFamily,
    aiCandidates: Number(pending),
    categoryOptions: catalog.categoryOptions,
    categoryLabels: labelsFor(catalog, [...memRows.map((m) => m.categoryId), ...[...groups.values()].map((g) => g.categoryId)]),
    confirmThreshold: MEMORY_CONFIRM_THRESHOLD,
    aiMaxPerRun: AI_MAX_PER_RUN,
  };
}
