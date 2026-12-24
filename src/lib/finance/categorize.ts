import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accounts, merchantMemory, rules, transactions, type CategorizedBy } from "@/lib/db/schema";
import type { RuleConditions } from "@/lib/db/schema/types";
import { isGenericMerchantKey, normalizeMerchant } from "./merchant";
import { regexTest } from "./regex";
import { planRuleSplit, type PlannedPart } from "./rule-split";
import { ruleReaches } from "./rules";

/**
 * Three-tier categorization:
 *   Tier 1 — ordered deterministic rules (the ones that reach the account: `ruleReaches`)
 *   Tier 2 — merchant memory (personal memory beats family memory; confirmed entries auto-apply,
 *            unconfirmed entries are applied as suggestions with needs_review = true); never for a
 *            key that names no merchant ("check", "deposit": isGenericMerchantKey). On a shared account
 *            personal memory adds nothing its members can't see there already (`shownOnShared`)
 *   Tier 3 — optional AI fallback (src/lib/ai/categorizer.ts; leaves needs_review = true until a
 *            person approves it, which confirms it into Tier 2)
 */

export const MEMORY_CONFIRM_THRESHOLD = 2;

type RuleRow = typeof rules.$inferSelect;
type MemoryRow = typeof merchantMemory.$inferSelect;

export interface CategorizationContext {
  rules: RuleRow[];
  /** merchantKey -> memories (family + personal) */
  memory: Map<string, MemoryRow[]>;
  accounts: Map<string, { ownerUserId: string; shared: boolean }>;
  /**
   * Personal memory entries whose merchant and category already stand together on a shared account of their owner, and
   * whether the name they learned does too. The rest may come from a private account: applied to a shared one, they would show
   * every member the name given there, and that the merchant is on it.
   */
  shownOnShared: Map<string, { name: boolean }>;
}

export interface CategorizeInput {
  accountId: string;
  amountCents: number;
  description: string;
  merchantName?: string | null;
}

export interface CategorizeOutput {
  payee: string;
  merchantKey: string;
  categoryId: string | null;
  /**
   * A rule split the charge: these parts (adding up to it, `categoryId` null). The caller inserts the row with
   * `isSplit` and then the parts (`insertPlannedSplits`).
   */
  split: PlannedPart[] | null;
  isTransfer: boolean;
  isExcluded: boolean;
  tags: string[];
  categorizedBy: CategorizedBy;
  needsReview: boolean;
  matchedRuleIds: string[];
}

export async function loadCategorizationContext(
  db: DbOrTx,
  householdId: string,
  merchantKeys?: string[],
): Promise<CategorizationContext> {
  const [ruleRows, accountRows] = await Promise.all([
    db
      .select()
      .from(rules)
      .where(and(eq(rules.householdId, householdId), eq(rules.isEnabled, true)))
      .orderBy(asc(rules.priority), asc(rules.createdAt)),
    db
      .select({ id: accounts.id, ownerUserId: accounts.createdByUserId, visibility: accounts.visibility })
      .from(accounts)
      .where(eq(accounts.householdId, householdId)),
  ]);
  const memRows =
    merchantKeys && merchantKeys.length === 0
      ? []
      : await db
          .select()
          .from(merchantMemory)
          .where(
            and(
              eq(merchantMemory.householdId, householdId),
              merchantKeys ? inArray(merchantMemory.merchantKey, merchantKeys) : sql`true`,
            ),
          );
  const memory = new Map<string, MemoryRow[]>();
  for (const m of memRows) {
    const list = memory.get(m.merchantKey) ?? [];
    list.push(m);
    memory.set(m.merchantKey, list);
  }
  return {
    rules: ruleRows,
    memory,
    accounts: new Map(accountRows.map((a) => [a.id, { ownerUserId: a.ownerUserId, shared: a.visibility === "shared" }])),
    shownOnShared: await loadShownOnShared(db, householdId, memRows.filter((m) => m.ownerUserId && m.categoryId).map((m) => m.id)),
  };
}

async function loadShownOnShared(db: DbOrTx, householdId: string, memoryIds: string[]): Promise<Map<string, { name: boolean }>> {
  if (!memoryIds.length) return new Map();
  const rows = await db
    .select({ id: merchantMemory.id, name: sql<boolean>`coalesce(bool_or(${transactions.payee} = ${merchantMemory.cleanPayee}), false)` })
    .from(merchantMemory)
    .innerJoin(
      transactions,
      and(
        eq(transactions.householdId, householdId),
        eq(transactions.merchantKey, merchantMemory.merchantKey),
        eq(transactions.categoryId, merchantMemory.categoryId),
      ),
    )
    .innerJoin(
      accounts,
      and(eq(accounts.id, transactions.accountId), eq(accounts.createdByUserId, merchantMemory.ownerUserId), eq(accounts.visibility, "shared")),
    )
    .where(inArray(merchantMemory.id, memoryIds))
    .groupBy(merchantMemory.id);
  return new Map(rows.map((r) => [r.id, { name: r.name }]));
}

const regexCache = new Map<string, ReturnType<typeof regexTest>>();
function compiled(pattern: string, caseSensitive: boolean) {
  const key = `${caseSensitive ? "s" : "i"}:${pattern}`;
  let re = regexCache.get(key);
  if (re === undefined) {
    re = regexTest(pattern, caseSensitive);
    if (regexCache.size > 500) regexCache.clear();
    regexCache.set(key, re);
  }
  return re;
}

export function ruleMatches(c: RuleConditions, input: CategorizeInput, payee: string): boolean {
  if (c.accountIds?.length && !c.accountIds.includes(input.accountId)) return false;
  if (c.direction === "inflow" && input.amountCents <= 0) return false;
  if (c.direction === "outflow" && input.amountCents >= 0) return false;
  const abs = Math.abs(input.amountCents);
  if (c.amountMinCents != null && abs < c.amountMinCents) return false;
  if (c.amountMaxCents != null && abs > c.amountMaxCents) return false;
  if (c.payee) {
    const hay = `${input.description} ${payee}`;
    const cs = !!c.payee.caseSensitive;
    const h = cs ? hay : hay.toLowerCase();
    const v = cs ? c.payee.value : c.payee.value.toLowerCase();
    switch (c.payee.op) {
      case "contains":
        if (!h.includes(v)) return false;
        break;
      case "equals":
        if ((cs ? payee : payee.toLowerCase()) !== v) return false;
        break;
      case "starts_with":
        if (!(cs ? input.description : input.description.toLowerCase()).startsWith(v)) return false;
        break;
      case "regex": {
        if (!compiled(c.payee.value, cs)?.(hay)) return false;
        break;
      }
    }
  }
  return true;
}

export function categorize(ctx: CategorizationContext, input: CategorizeInput): CategorizeOutput {
  const { key, display } = normalizeMerchant(input.description, input.merchantName);
  const account = ctx.accounts.get(input.accountId) ?? { ownerUserId: null, shared: false };
  const out: CategorizeOutput = {
    payee: display,
    merchantKey: key,
    categoryId: null,
    split: null,
    isTransfer: false,
    isExcluded: false,
    tags: [],
    categorizedBy: "none",
    needsReview: true,
    matchedRuleIds: [],
  };
  /** A fixed split larger than the charge put it in one category: a person should look. */
  let flag = false;
  let reviewed = false;
  let named = false;

  // Tier 1: rules
  for (const rule of ctx.rules) {
    if (!ruleReaches(rule, account)) continue;
    if (!ruleMatches(rule.conditions, input, out.payee)) continue;
    const a = rule.actions;
    out.matchedRuleIds.push(rule.id);
    if (a.markReviewed) reviewed = true;
    if (a.setPayee) {
      out.payee = a.setPayee;
      named = true;
    }
    if (a.split) {
      const o = planRuleSplit(a.split, input.amountCents);
      out.split = o.kind === "split" ? o.parts : null;
      out.categoryId = o.kind === "split" ? null : o.categoryId;
      out.categorizedBy = "rule";
      flag = o.kind === "category" && o.review;
    } else if (a.setCategoryId) {
      out.categoryId = a.setCategoryId;
      out.split = null;
      out.categorizedBy = "rule";
      flag = false;
    }
    if (a.setTransfer !== undefined) out.isTransfer = a.setTransfer;
    if (a.setExcluded !== undefined) out.isExcluded = a.setExcluded;
    if (a.addTags?.length) out.tags = Array.from(new Set([...out.tags, ...a.addTags]));
    if (rule.stopProcessing) break;
  }
  // A transfer isn't split (a later rule may have called it one).
  if (out.isTransfer) out.split = null;
  if (out.categoryId || out.split || out.isTransfer) {
    out.needsReview = flag;
    return out;
  }

  // Tier 2: merchant memory (personal for the account owner first, then family)
  const mems = isGenericMerchantKey(key) ? [] : (ctx.memory.get(key) ?? []);
  const own = mems.find((m) => m.ownerUserId && m.ownerUserId === account.ownerUserId);
  const shown = own && account.shared ? ctx.shownOnShared.get(own.id) : { name: true };
  const mem = own && shown ? own : mems.find((m) => !m.ownerUserId);
  if (mem) {
    // A rule that only renames wins over the learned name; the category still comes from memory.
    if (mem.cleanPayee && !named && (mem !== own || shown?.name)) out.payee = mem.cleanPayee;
    if (mem.categoryId) {
      out.categoryId = mem.categoryId;
      out.categorizedBy = "memory";
      out.needsReview = !(mem.isConfirmed || mem.confidence >= MEMORY_CONFIRM_THRESHOLD);
    }
  }
  if (reviewed) out.needsReview = false;
  return out;
}

/** Which of these transactions (a query for their ids) the rules call a transfer as they stand today, matched with nothing. */
export async function transfersByRule(db: DbOrTx, rows: SQL): Promise<string[]> {
  const found = await db.execute<{ id: string; household_id: string; account_id: string; cents: string; description: string; payee: string }>(sql`
    select id::text as id, household_id::text as household_id, account_id::text as account_id, amount_cents::text as cents, raw_description as description, payee
    from transactions where id in (${rows}) and not is_split`);
  if (!found.length) return [];
  const ctx = await loadCategorizationContext(db, found[0].household_id, []);
  if (!ctx.rules.some((r) => r.actions.setTransfer)) return [];
  return found
    .filter((r) => {
      const input = { accountId: r.account_id, amountCents: Number(r.cents), description: r.description };
      // The name it came with isn't kept: a rule may have gone by it.
      return categorize(ctx, input).isTransfer || categorize(ctx, { ...input, merchantName: r.payee }).isTransfer;
    })
    .map((r) => r.id);
}

/**
 * Whose memory a person's confirmation writes to. Family memory is visible to every member, so
 * learning from a personal account always stays in the editor's (= the account owner's) personal
 * memory, even with a family category — otherwise the memory list would reveal which merchants
 * appear on someone's private accounts. Personal categories are always personal memory.
 */
export function memoryOwnerFor(
  userId: string,
  categoryScope: "family" | "personal",
  accountVisibility: "personal" | "shared",
): string | null {
  return categoryScope === "personal" || accountVisibility === "personal" ? userId : null;
}

/**
 * What a household learns is written by one change at a time, until it is saved: two people filing the same shops at once in
 * another order would each wait for the other, and a shop new to both would be added twice.
 */
const learnInTurn = (db: DbOrTx, householdId: string) =>
  db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`dm-merchant-memory:${householdId}`}, 0))`);

/**
 * Learn from a user's manual categorization: bump confidence when consistent, reset when changed.
 * `ownerUserId` comes from `memoryOwnerFor` (personal memory, or family memory for shared rows).
 */
export async function learnFromUserEdit(
  db: DbOrTx,
  params: {
    householdId: string;
    merchantKey: string | null;
    categoryId: string | null;
    cleanPayee?: string | null;
    ownerUserId: string | null;
  },
) {
  if (!params.merchantKey || !params.categoryId || isGenericMerchantKey(params.merchantKey)) return;
  await learnInTurn(db, params.householdId);
  const existing = await db.query.merchantMemory.findFirst({
    where: and(
      eq(merchantMemory.householdId, params.householdId),
      eq(merchantMemory.merchantKey, params.merchantKey),
      params.ownerUserId ? eq(merchantMemory.ownerUserId, params.ownerUserId) : sql`${merchantMemory.ownerUserId} is null`,
    ),
  });
  if (!existing) {
    await db.insert(merchantMemory).values({
      householdId: params.householdId,
      ownerUserId: params.ownerUserId,
      merchantKey: params.merchantKey,
      cleanPayee: params.cleanPayee ?? null,
      categoryId: params.categoryId,
      confidence: 1,
      source: "user",
    });
    return;
  }
  const same = existing.categoryId === params.categoryId;
  const confidence = same ? existing.confidence + 1 : 1;
  await db
    .update(merchantMemory)
    .set({
      categoryId: params.categoryId,
      cleanPayee: params.cleanPayee ?? existing.cleanPayee,
      confidence,
      isConfirmed: same ? existing.isConfirmed || confidence >= MEMORY_CONFIRM_THRESHOLD : false,
      source: "user",
    })
    .where(eq(merchantMemory.id, existing.id));
}

/**
 * A person approved a suggestion (AI or unconfirmed memory) for this merchant: store it as
 * confirmed Tier 2 memory so it auto-applies from now on.
 */
export async function approveIntoMemory(
  db: DbOrTx,
  params: {
    householdId: string;
    merchantKey: string | null;
    categoryId: string;
    cleanPayee?: string | null;
    ownerUserId: string | null;
    source: "user" | "ai" | "rule" | "import";
  },
) {
  if (!params.merchantKey || isGenericMerchantKey(params.merchantKey)) return;
  await learnInTurn(db, params.householdId);
  const existing = await db.query.merchantMemory.findFirst({
    where: and(
      eq(merchantMemory.householdId, params.householdId),
      eq(merchantMemory.merchantKey, params.merchantKey),
      params.ownerUserId ? eq(merchantMemory.ownerUserId, params.ownerUserId) : sql`${merchantMemory.ownerUserId} is null`,
    ),
  });
  if (!existing) {
    await db.insert(merchantMemory).values({
      householdId: params.householdId,
      ownerUserId: params.ownerUserId,
      merchantKey: params.merchantKey,
      cleanPayee: params.cleanPayee ?? null,
      categoryId: params.categoryId,
      confidence: MEMORY_CONFIRM_THRESHOLD,
      isConfirmed: true,
      source: params.source,
    });
    return;
  }
  await db
    .update(merchantMemory)
    .set({
      categoryId: params.categoryId,
      cleanPayee: params.cleanPayee ?? existing.cleanPayee,
      confidence: Math.max(existing.categoryId === params.categoryId ? existing.confidence + 1 : 1, MEMORY_CONFIRM_THRESHOLD),
      isConfirmed: true,
      source: params.source,
      updatedAt: new Date(),
    })
    .where(eq(merchantMemory.id, existing.id));
}
