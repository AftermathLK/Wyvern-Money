"use server";

import { isDeepStrictEqual } from "node:util";
import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, hasAccess, isAdmin, listAccessibleAccounts, requireSession, type AuthContext } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { categories, rules, transactions, transactionSplits } from "@/lib/db/schema";
import type { RuleActions, RuleConditions } from "@/lib/db/schema/types";
import { accountsSeen, canEditRule, loadRuleCandidates, matchesRule, ruleAsSeen, visibleRulesWhere } from "@/lib/data/rules";
import { cleanActions, cleanConditions, ruleActionsSchema, ruleConditionsSchema, ruleDraftSchema, ruleEffect, type RuleDraft, type RulePatch } from "@/lib/finance/rules";
import { ruleSplitCategoryIds } from "@/lib/finance/rule-split";
import { setActor } from "@/lib/db/actor";
import { logPartsChange } from "@/lib/finance/history-log";
import { lockAccountGroups } from "@/lib/finance/merge";
import { insertPlannedSplits, loadSplitParts } from "@/lib/finance/splits";
import { dissolvePair } from "@/lib/finance/transfers";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";
import { lockTransactionRows } from "@/lib/finance/row-locks";

/** A retroactive run touches at most this many rows (the rest wait for the next run). */
const MAX_APPLY = 5000;
const PREVIEW_SAMPLE = 15;

type RuleRow = typeof rules.$inferSelect;

async function loadVisibleRule(auth: AuthContext, id: string): Promise<RuleRow> {
  const r = await db.query.rules.findFirst({ where: and(eq(rules.id, z.uuid().parse(id)), visibleRulesWhere(auth)) });
  if (!r || !ruleAsSeen(auth, r, await accountsSeen(auth))) throw new AuthorizationError("That rule no longer exists.");
  return r;
}

async function loadEditableRule(auth: AuthContext, id: string): Promise<RuleRow> {
  const r = await loadVisibleRule(auth, id);
  if (!canEditRule(auth, r)) throw new AuthorizationError("Only an admin or the person who made this family rule can change it.");
  return r;
}

function done() {
  revalidatePath("/rules");
  revalidatePath("/transactions");
}

/**
 * Validate a draft against what the caller may do:
 * - family rules may only set family categories (they run on shared accounts), and making one, or turning a personal one into
 *   one, takes editor access to a shared account;
 * - personal rules may set family categories or the caller's own personal ones;
 * - account filters name only accounts the caller can see (personal rules: accounts they own; family rules: shared ones, since the
 *   others would see a private one named). What an edited rule already had stays: an account that went private since, and the ones
 *   the caller can't see, on which it goes on running even when they were all it had (an empty filter would mean any account).
 */
async function resolveDraft(auth: AuthContext, input: RuleDraft, existing?: RuleRow) {
  const d = ruleDraftSchema.parse(input);
  const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: true });

  if (d.scope === "family" && existing?.scope !== "family" && !isAdmin(auth)) {
    const canEditShared = accounts.some((a) => a.visibility === "shared" && hasAccess(a.accessLevel, "editor"));
    if (!canEditShared) throw new AuthorizationError("You need editor access to a shared account to create family rules.");
  }
  if (existing && existing.scope !== d.scope) {
    const mine = existing.scope === "personal" ? existing.ownerUserId === auth.user.id : existing.createdByUserId === auth.user.id;
    if (!mine) throw new AuthorizationError("Only the person who made this rule can change whether it's family or personal.");
  }

  const conditions = cleanConditions(d.conditions);
  const actions = cleanActions(d.actions);

  const visible = new Set(accounts.map((a) => a.id));
  const had = existing?.conditions.accountIds ?? [];
  const hidden = had.filter((id) => !visible.has(id));
  const picked = conditions.accountIds ?? [];
  if (picked.length) {
    const allowed = new Set(accounts.filter((a) => (d.scope === "personal" ? a.createdByUserId === auth.user.id : a.visibility === "shared")).map((a) => a.id));
    if (d.scope === "family" && existing?.scope === "family") for (const id of had) if (visible.has(id)) allowed.add(id);
    const bad = picked.filter((id) => !allowed.has(id));
    if (bad.length) {
      if (d.scope === "personal") throw new UserFacingError("A personal rule can only filter on accounts you own.");
      if (bad.some((id) => !visible.has(id))) throw new UserFacingError("Unknown account in the rule.");
      throw new UserFacingError("Everyone sees a family rule, so it can only name shared accounts. For a private account, make it a personal rule.");
    }
  }
  if (picked.length || (hidden.length && hidden.length === had.length)) {
    const all = [...new Set([...picked, ...hidden])];
    // In the order it had them, so a rule saved as it was is still the same rule.
    conditions.accountIds = all.length === had.length && all.every((id) => had.includes(id)) ? had : all;
  }

  // Every category the rule sets: one, or each part of its split.
  const categoryIds = [...(actions.setCategoryId ? [actions.setCategoryId] : []), ...(actions.split ? ruleSplitCategoryIds(actions.split) : [])];
  if (categoryIds.length) {
    const found = await db.query.categories.findMany({
      where: and(inArray(categories.id, categoryIds), eq(categories.householdId, auth.user.householdId)),
    });
    for (const id of categoryIds) {
      const cat = found.find((c) => c.id === id);
      if (!cat) throw new UserFacingError("Unknown category.");
      if (cat.scope === "personal") {
        if (cat.ownerUserId !== auth.user.id) throw new UserFacingError("Unknown category.");
        if (d.scope === "family") throw new UserFacingError("A family rule can't assign a personal category — make it a personal rule.");
      }
    }
  }
  return { d, conditions, actions };
}

export async function saveRuleAction(input: RuleDraft, saveId?: string) {
  return runSave(input?.id ? undefined : saveId, input, async () => {
    const auth = await requireSession();
    const existing = input.id ? await loadEditableRule(auth, input.id) : undefined;
    const { d, conditions, actions } = await resolveDraft(auth, input, existing);
    const values = {
      name: d.name,
      scope: d.scope,
      ownerUserId: d.scope === "personal" ? auth.user.id : null,
      isEnabled: d.isEnabled,
      stopProcessing: d.stopProcessing,
      conditions,
      actions,
      updatedAt: new Date(),
    };
    let id: string;
    if (existing) {
      // Whoever changes what it does, or switches it on again, answers for it: from now on it runs on their private accounts, not on
      // those of whoever wrote it before (who may have switched it off to keep it from them).
      const does = (r: Pick<typeof values, "scope" | "conditions" | "actions" | "stopProcessing">) => [r.scope, r.conditions, r.actions, r.stopProcessing];
      const rewritten = !isDeepStrictEqual(does(values), does(existing));
      await db
        .update(rules)
        .set({ ...values, writtenByUserId: rewritten ? auth.user.id : writerIfSwitchedOn(auth, d.isEnabled) })
        .where(eq(rules.id, existing.id));
      id = existing.id;
    } else {
      const [{ top }] = await db
        .select({ top: max(rules.priority) })
        .from(rules)
        .where(eq(rules.householdId, auth.user.householdId));
      const [row] = await db
        .insert(rules)
        .values({ ...values, householdId: auth.user.householdId, priority: (top ?? 0) + 10, createdByUserId: auth.user.id, writtenByUserId: auth.user.id })
        .returning({ id: rules.id });
      id = row.id;
    }
    done();
    return { id };
  });
}

export async function deleteRuleAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const r = await loadEditableRule(auth, input.id);
    await db.delete(rules).where(eq(rules.id, r.id));
    done();
    return null;
  });
}

/** Its author, or the caller when this switches on a rule that is off (`ruleReaches`). */
function writerIfSwitchedOn(auth: AuthContext, enabled: boolean) {
  return enabled ? sql`case when ${rules.isEnabled} then ${rules.writtenByUserId} else ${auth.user.id}::uuid end` : rules.writtenByUserId;
}

/** Switching a family rule on again makes it the caller's, as changing it would. */
export async function setRuleEnabledAction(input: { id: string; enabled: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const enabled = z.boolean().parse(input.enabled);
    const r = await loadEditableRule(auth, input.id);
    await db.update(rules).set({ isEnabled: enabled, writtenByUserId: writerIfSwitchedOn(auth, enabled), updatedAt: new Date() }).where(eq(rules.id, r.id));
    done();
    return null;
  });
}

/**
 * Move a rule one step up or down among the rules the caller sees. Rules run in one household-wide
 * order, so the whole list is renumbered (10, 20, …) with every other rule keeping its relative place. A family rule moved by
 * someone else becomes theirs, as changing it would: ahead of a "Stop here" rule it does more than its author let it do on their
 * private accounts. Always, so nobody learns from it what private rules it passed.
 */
export async function moveRuleAction(input: { id: string; direction: "up" | "down" }) {
  return runAction(async () => {
    const auth = await requireSession();
    const direction = z.enum(["up", "down"]).parse(input.direction);
    const target = await loadEditableRule(auth, input.id);
    const seen = await accountsSeen(auth);
    await db.transaction(async (trx) => {
      // Serialize concurrent reorders within the household.
      await trx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rules-order:${auth.user.householdId}`}))`);
      const all = await trx
        .select()
        .from(rules)
        .where(eq(rules.householdId, auth.user.householdId))
        .orderBy(asc(rules.priority), asc(rules.createdAt));
      const visible = all.filter((r) => (r.scope === "family" || r.ownerUserId === auth.user.id) && ruleAsSeen(auth, r, seen));
      const vi = visible.findIndex((r) => r.id === target.id);
      const neighbor = visible[direction === "up" ? vi - 1 : vi + 1];
      if (vi < 0 || !neighbor) return;
      const order = all.filter((r) => r.id !== target.id);
      const ni = order.findIndex((r) => r.id === neighbor.id);
      order.splice(direction === "up" ? ni : ni + 1, 0, all.find((r) => r.id === target.id)!);
      for (const [i, r] of order.entries()) {
        const priority = (i + 1) * 10;
        if (r.priority !== priority) await trx.update(rules).set({ priority }).where(eq(rules.id, r.id));
      }
      if (target.scope === "family") await trx.update(rules).set({ writtenByUserId: auth.user.id }).where(eq(rules.id, target.id));
    });
    done();
    return null;
  });
}

export interface RulePreviewRow {
  id: string;
  date: string;
  payee: string;
  rawDescription: string;
  amountCents: number;
  accountName: string;
  categoryId: string | null;
  isTransfer: boolean;
  isSplit: boolean;
  /** Fields this rule would change on the row ("payee", "category", "split", "transfer", "excluded", "tags", "reviewed"). */
  changes: string[];
  editable: boolean;
  userEdited: boolean;
}

export interface RulePreview {
  matched: number;
  /** Rows the caller may edit whose values would change, user-edited rows excluded. */
  wouldChange: number;
  /** Additional rows that would change only if user-edited rows are included. */
  wouldChangeEdited: number;
  /** Matching rows on accounts the caller can only view. */
  readOnly: number;
  sample: RulePreviewRow[];
}

function changedFields(p: RulePatch): string[] {
  const out: string[] = [];
  if (p.payee !== undefined) out.push("payee");
  if (p.categoryId !== undefined) out.push("category");
  if (p.split !== undefined) out.push("split");
  if (p.isTransfer !== undefined) out.push("transfer");
  if (p.isExcluded !== undefined) out.push("excluded");
  if (p.tags !== undefined) out.push("tags");
  if (p.needsReview !== undefined) out.push("reviewed");
  return out;
}

const previewSchema = z.object({
  /** A saved rule about to run as it is: it reaches what its author's rules reach. Without it, the caller is writing one. */
  id: z.uuid().optional(),
  scope: z.enum(["family", "personal"]),
  conditions: ruleConditionsSchema,
  actions: ruleActionsSchema,
});

/** Live match preview for the rule builder, over the caller's visible transactions only. */
export async function previewRuleAction(input: { id?: string; scope: "family" | "personal"; conditions: unknown; actions: unknown }) {
  return runAction(async (): Promise<RulePreview> => {
    const auth = await requireSession();
    const d = previewSchema.parse(input);
    const conditions: RuleConditions = cleanConditions(d.conditions);
    const actions: RuleActions = cleanActions(d.actions);
    const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: false });
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const candidates = await loadRuleCandidates(auth, accounts);
    const saved = d.id ? await loadVisibleRule(auth, d.id) : null;
    const rule = saved ?? { scope: d.scope, ownerUserId: auth.user.id, createdByUserId: auth.user.id, writtenByUserId: auth.user.id, conditions };
    const res: RulePreview = { matched: 0, wouldChange: 0, wouldChangeEdited: 0, readOnly: 0, sample: [] };
    for (const t of candidates) {
      const acc = accById.get(t.accountId);
      if (!matchesRule(rule, t, acc)) continue;
      res.matched++;
      const editable = hasAccess(acc!.accessLevel, "editor");
      const changes = changedFields(ruleEffect(t, actions));
      const userEdited = !!t.userModifiedAt;
      if (!editable) res.readOnly++;
      else if (changes.length) {
        if (userEdited) res.wouldChangeEdited++;
        else res.wouldChange++;
      }
      if (res.sample.length < PREVIEW_SAMPLE) {
        res.sample.push({
          id: t.id,
          date: t.date,
          payee: t.payee,
          rawDescription: t.rawDescription,
          amountCents: t.amountCents,
          accountName: acc!.customName || acc!.name,
          categoryId: t.categoryId,
          isTransfer: t.isTransfer,
          isSplit: t.isSplit,
          changes,
          editable,
          userEdited,
        });
      }
    }
    return res;
  });
}

/**
 * Run a saved rule over existing transactions the caller may edit (last two years). Rows a person
 * edited by hand are skipped unless `includeEdited`; split rows keep their category.
 */
export async function applyRuleAction(input: { id: string; includeEdited?: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const includeEdited = z.boolean().optional().parse(input.includeEdited) ?? false;
    const rule = await loadVisibleRule(auth, input.id);
    const accounts = (await listAccessibleAccounts(auth, "all", { includeArchived: false })).filter((a) => hasAccess(a.accessLevel, "editor"));
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const candidates = await loadRuleCandidates(auth, accounts);
    const work: { id: string; amountCents: number; patch: RulePatch; transferPairId: string | null }[] = [];
    let skippedEdited = 0;
    for (const t of candidates) {
      if (!matchesRule(rule, t, accById.get(t.accountId))) continue;
      const patch = ruleEffect(t, rule.actions);
      if (!Object.keys(patch).length) continue;
      if (t.userModifiedAt && !includeEdited) {
        skippedEdited++;
        continue;
      }
      work.push({ id: t.id, amountCents: t.amountCents, patch, transferPairId: t.transferPairId });
      if (work.length >= MAX_APPLY) break;
    }
    if (work.length) {
      await db.transaction(async (trx) => {
        await lockAccountGroups(trx, auth.user.householdId);
        const before = new Map(candidates.map((r) => [r.id, r]));
        // The rows and their transfer partners, locked in id order. Any change since they were read (their split
        // parts included) moved the version, and the effect worked out from them may no longer fit.
        const locked = await lockTransactionRows(trx, auth.user.householdId, work.flatMap((w) => [w.id, w.transferPairId]));
        const current = locked.filter((r) => work.some((w) => w.id === r.id));
        const changed = current.some((r) => r.version !== before.get(r.id)?.version);
        if (changed || current.length !== work.length) {
          throw new UserFacingError("Transactions changed while applying the rule. Refresh and try again.");
        }
        await setActor(trx, "rule", auth.user.id);
        const now = new Date();
        for (const w of work) {
          if (w.patch.isTransfer === false && w.transferPairId) {
            await dissolvePair(trx, w.id);
          }
          const { split, ...columns } = w.patch;
          await trx
            .update(transactions)
            .set({ ...columns, ...(split ? { isSplit: true, categoryId: null } : {}), updatedAt: now })
            .where(and(eq(transactions.id, w.id), eq(transactions.householdId, auth.user.householdId)));
          if (split) {
            await logPartsChange(trx, w.id, (await loadSplitParts(trx, [w.id])).get(w.id) ?? [], split);
            await trx.delete(transactionSplits).where(eq(transactionSplits.transactionId, w.id));
            await insertPlannedSplits(trx, [{ transactionId: w.id, amountCents: w.amountCents, parts: split }]);
          }
        }
        await trx
          .update(rules)
          .set({ matchCount: sql`${rules.matchCount} + ${work.length}`, lastMatchedAt: now })
          .where(eq(rules.id, rule.id));
      });
    }
    revalidatePath("/rules");
    revalidatePath("/transactions");
    revalidatePath("/overview");
    revalidatePath("/budget");
    return { updated: work.length, skippedEdited, capped: work.length >= MAX_APPLY };
  });
}
