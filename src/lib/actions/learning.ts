"use server";

import { and, eq, inArray } from "drizzle-orm";
import { keyMustBeTypedAgain } from "@/lib/ai/endpoint-key";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, hasAccess, isAdmin, listAccessibleAccounts, requireSession, type AuthContext } from "@/lib/auth/dal";
import { aiKeyAad, AI_MAX_PER_RUN, loadAiConfig, normalizeBaseUrl, runAiCategorization, testAiConnection } from "@/lib/ai/categorizer";
import { encryptString } from "@/lib/crypto";
import { db } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { aiSettings, categories, merchantMemory, transactions } from "@/lib/db/schema";
import { canEditFamilyLearning } from "@/lib/data/learning";
import { approveIntoMemory, memoryOwnerFor } from "@/lib/finance/categorize";
import { normalizeMerchant } from "@/lib/finance/merchant";
import { lockTransactionRows } from "@/lib/finance/row-locks";
import { runAction, UserFacingError } from "./result";

const MAX_IDS = 1000;

declare global {
  var __dmAiCooldown: Map<string, number> | undefined;
}

function done() {
  revalidatePath("/rules", "layout");
  revalidatePath("/transactions");
  revalidatePath("/budget");
  revalidatePath("/overview");
}

/** Category the caller may use: family, or their own personal one (`familyOnly` forbids personal). */
async function assertCategory(auth: AuthContext, categoryId: string, familyOnly: boolean) {
  const cat = await db.query.categories.findFirst({
    where: and(eq(categories.id, categoryId), eq(categories.householdId, auth.user.householdId)),
  });
  // Another member's personal one is never confirmed to exist.
  if (!cat || (cat.scope === "personal" && cat.ownerUserId !== auth.user.id)) throw new UserFacingError("Unknown category.");
  if (cat.scope === "personal" && familyOnly) throw new UserFacingError("Family memory can only point at a family category.");
  return cat;
}

async function loadEditableMemory(auth: AuthContext, id: string) {
  const m = await db.query.merchantMemory.findFirst({
    where: and(eq(merchantMemory.id, z.uuid().parse(id)), eq(merchantMemory.householdId, auth.user.householdId)),
  });
  if (!m || (m.ownerUserId && m.ownerUserId !== auth.user.id)) throw new AuthorizationError("That memory entry no longer exists.");
  if (!m.ownerUserId && !(await canEditFamilyLearning(auth))) {
    throw new AuthorizationError("You need editor access to a shared account to change family memory.");
  }
  return m;
}

const memorySchema = z.object({
  id: z.uuid(),
  cleanPayee: z.string().trim().max(120).nullable(),
  categoryId: z.uuid().nullable(),
  confirmed: z.boolean(),
});

/** Edit a merchant memory entry. Confirmed entries auto-apply to new transactions; unconfirmed ones only suggest. */
export async function updateMemoryAction(input: z.input<typeof memorySchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = memorySchema.parse(input);
    const m = await loadEditableMemory(auth, d.id);
    if (d.categoryId && d.categoryId !== m.categoryId) await assertCategory(auth, d.categoryId, !m.ownerUserId);
    await db
      .update(merchantMemory)
      .set({
        cleanPayee: d.cleanPayee || null,
        categoryId: d.categoryId,
        isConfirmed: d.confirmed,
        // Un-confirming must stick: drop confidence below the auto-confirm threshold.
        ...(d.confirmed ? {} : { confidence: 1 }),
        source: "user",
        updatedAt: new Date(),
      })
      .where(eq(merchantMemory.id, m.id));
    done();
    return null;
  });
}

export async function deleteMemoryAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const m = await loadEditableMemory(auth, input.id);
    await db.delete(merchantMemory).where(eq(merchantMemory.id, m.id));
    done();
    return null;
  });
}

/** Load rows by id and require editor access to every one (one access lookup per account). */
async function editableRows(auth: AuthContext, ids: string[]) {
  const unique = [...new Set(ids)];
  const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: true });
  const editable = new Set(accounts.filter((a) => hasAccess(a.accessLevel, "editor")).map((a) => a.id));
  const rows = await db
    .select()
    .from(transactions)
    .where(and(inArray(transactions.id, unique), eq(transactions.householdId, auth.user.householdId)));
  if (rows.length !== unique.length || rows.some((r) => !editable.has(r.accountId))) throw new AuthorizationError();
  const visibility = new Map(accounts.map((a) => [a.id, a.visibility]));
  return rows.map((r) => ({ ...r, accountVisibility: visibility.get(r.accountId) ?? "personal" }));
}

const reviewSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(MAX_IDS),
  decision: z.enum(["approve", "reject"]),
  /** Approve with a different category than the model picked. */
  categoryId: z.uuid().optional(),
});

/**
 * Review AI suggestions. Approving settles the rows and confirms the merchant into Tier 2 memory
 * (family memory for a family category, the caller's personal memory for their personal one), so the
 * same merchant is categorized without the model next time. Rejecting clears the category.
 */
export async function reviewAiSuggestionsAction(input: z.input<typeof reviewSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = reviewSchema.parse(input);
    const open = (r: Pick<typeof transactions.$inferSelect, "categorizedBy" | "needsReview" | "isSplit">) => r.categorizedBy === "ai" && r.needsReview && !r.isSplit;
    const shown = (await editableRows(auth, d.ids)).filter(open);
    const now = new Date();
    const touch = { userModifiedAt: now, userModifiedBy: auth.user.id, updatedAt: now };
    const override = d.categoryId && d.decision === "approve" ? await assertCategory(auth, d.categoryId, false) : null;
    const updated = await db.transaction(async (trx) => {
      // Reviewed or split meanwhile: left alone, decided on the locked rows.
      const still = new Map((await lockTransactionRows(trx, auth.user.householdId, shown.map((r) => r.id))).filter(open).map((r) => [r.id, r]));
      const rows = shown.flatMap((r) => (still.has(r.id) ? [{ ...r, ...still.get(r.id)! }] : []));
      if (!rows.length) throw new UserFacingError("Those suggestions were already reviewed.");
      await setActor(trx, "person", auth.user.id);
      if (d.decision === "reject") {
        await trx
          .update(transactions)
          .set({ categoryId: null, categorizedBy: "none", needsReview: true, ...touch })
          .where(inArray(transactions.id, rows.map((r) => r.id)));
        return rows.length;
      }
      const learned = new Set<string>();
      for (const r of rows) {
        const categoryId = override?.id ?? r.categoryId!;
        await trx
          .update(transactions)
          .set({ categoryId, categorizedBy: override ? "user" : "ai", needsReview: false, ...touch })
          .where(eq(transactions.id, r.id));
        const key = r.merchantKey ?? normalizeMerchant(r.rawDescription).key;
        if (!key) continue;
        const cat = override ?? (await trx.query.categories.findFirst({ where: eq(categories.id, categoryId) }));
        // Never write memory for someone else's personal category.
        if (!cat || (cat.scope === "personal" && cat.ownerUserId !== auth.user.id)) continue;
        const owner = memoryOwnerFor(auth.user.id, cat.scope, r.accountVisibility);
        if (learned.has(`${key}|${owner}`)) continue;
        learned.add(`${key}|${owner}`);
        await approveIntoMemory(trx, {
          householdId: auth.user.householdId,
          merchantKey: key,
          categoryId,
          cleanPayee: r.payee,
          ownerUserId: owner,
          source: override ? "user" : "ai",
        });
      }
      return rows.length;
    });
    done();
    return { updated };
  });
}

const aiSettingsSchema = z.object({
  enabled: z.boolean(),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === "" || /^https?:\/\//i.test(v), "Use an http:// or https:// URL")
    .refine((v) => {
      if (!v) return true;
      try {
        new URL(v);
        return true;
      } catch {
        return false;
      }
    }, "That URL isn't valid"),
  model: z.string().trim().max(120),
  temperature: z.number().min(0).max(2),
  maxBatchSize: z.number().int().min(1).max(100),
  autoCategorize: z.boolean(),
  identifyCards: z.boolean().default(false),
  /** undefined = keep the stored key; "" = remove it; anything else = replace it. */
  apiKey: z.string().trim().max(500).optional(),
});

/** Admins only. The API key is stored AES-GCM encrypted and never returned to the browser. */
export async function saveAiSettingsAction(input: z.input<typeof aiSettingsSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    if (!isAdmin(auth)) throw new AuthorizationError("Only an owner or admin can configure the AI categorizer.");
    const d = aiSettingsSchema.parse(input);
    if (d.enabled && (!d.baseUrl || !d.model)) throw new UserFacingError("Set the endpoint URL and model before turning it on.");
    const existing = await db.query.aiSettings.findFirst({ where: eq(aiSettings.householdId, auth.user.householdId) });
    const baseUrl = d.baseUrl ? normalizeBaseUrl(d.baseUrl) : null;
    if (keyMustBeTypedAgain({ hasStoredKey: !!existing?.encryptedApiKey, storedUrl: existing?.baseUrl ?? null, newUrl: baseUrl, keyTyped: d.apiKey !== undefined })) {
      throw new UserFacingError("Enter the API key again to use it with a new endpoint address.");
    }
    const changedEndpoint = (existing?.baseUrl ?? null) !== baseUrl || (existing?.model ?? null) !== (d.model || null);
    const values = {
      enabled: d.enabled,
      baseUrl,
      model: d.model || null,
      temperature: d.temperature.toFixed(2),
      maxBatchSize: d.maxBatchSize,
      autoCategorize: d.autoCategorize,
      identifyCards: d.identifyCards,
      ...(d.apiKey === undefined ? {} : { encryptedApiKey: d.apiKey ? encryptString(d.apiKey, aiKeyAad(auth.user.householdId)) : null }),
      // A different endpoint/model/key needs a fresh test.
      ...(changedEndpoint || d.apiKey !== undefined ? { lastTestedAt: null, lastTestOk: null, lastTestMessage: null } : {}),
      updatedAt: new Date(),
    };
    await db
      .insert(aiSettings)
      .values({ householdId: auth.user.householdId, ...values })
      .onConflictDoUpdate({ target: aiSettings.householdId, set: values });
    revalidatePath("/rules", "layout");
    revalidatePath("/investments/collections");
    return null;
  });
}

/** Admins only: test the saved endpoint and record the result. */
export async function testAiConnectionAction() {
  return runAction(async () => {
    const auth = await requireSession();
    if (!isAdmin(auth)) throw new AuthorizationError("Only an owner or admin can test the AI categorizer.");
    const cfg = await loadAiConfig(auth.user.householdId);
    if (!cfg) throw new UserFacingError("Save an endpoint URL and model first.");
    const res = await testAiConnection(cfg);
    await db
      .update(aiSettings)
      .set({ lastTestedAt: new Date(), lastTestOk: res.ok, lastTestMessage: res.message, updatedAt: new Date() })
      .where(eq(aiSettings.householdId, auth.user.householdId));
    revalidatePath("/rules", "layout");
    return res;
  });
}

/**
 * Ask the model to suggest categories for uncategorized rows on accounts the caller may edit —
 * including the caller's own personal accounts, which automatic runs never send. Results wait in
 * the review queue (needs_review stays true).
 */
export async function categorizeUnreviewedAction() {
  return runAction(async () => {
    const auth = await requireSession();
    const cfg = await loadAiConfig(auth.user.householdId);
    if (!cfg?.enabled) throw new UserFacingError("The AI categorizer is off. An owner or admin can turn it on under AI categorizer.");
    const cooldown = (globalThis.__dmAiCooldown ??= new Map());
    const last = cooldown.get(auth.user.householdId) ?? 0;
    if (Date.now() - last < 30_000) throw new UserFacingError("A run just started — give it half a minute.");
    cooldown.set(auth.user.householdId, Date.now());
    try {
      const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: false });
      const ids = accounts.filter((a) => hasAccess(a.accessLevel, "editor")).map((a) => a.id);
      const res = await runAiCategorization(cfg, ids, { limit: AI_MAX_PER_RUN });
      done();
      return res;
    } finally {
      // Allow the next run as soon as this one finishes.
      cooldown.set(auth.user.householdId, Date.now() - 25_000);
    }
  });
}
