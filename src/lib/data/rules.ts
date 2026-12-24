import "server-only";
import { and, asc, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { hasAccess, isAdmin, listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { households, rules, transactions, users } from "@/lib/db/schema";
import type { RuleActions, RuleConditions } from "@/lib/db/schema/types";
import { ruleMatches } from "@/lib/finance/categorize";
import type { PlannedPart } from "@/lib/finance/rule-split";
import { ruleReaches, type RuleOwnership } from "@/lib/finance/rules";
import { loadSplitParts } from "@/lib/finance/splits";
import { getCategoryCatalog, labelsFor, type CategoryOption } from "./transactions";

/** How far back previews, match counts and retroactive runs look. */
export const RULE_LOOKBACK_DAYS = 730;

export interface RuleView {
  id: string;
  name: string;
  scope: "family" | "personal";
  isEnabled: boolean;
  stopProcessing: boolean;
  /** Its account filter names only accounts the viewer can see (`ruleAsSeen`). */
  conditions: RuleConditions;
  /** The viewer's own rule that is also limited to accounts they can't see (any more). Never said of someone else's. */
  elsewhere: boolean;
  actions: RuleActions;
  /** Matches among transactions the viewer can see (never counts other people's private rows). */
  visibleMatches: number;
  /** The newest of those, by date. When the rule last ran isn't shown: that can be on its author's private account. */
  newestMatch: string | null;
  createdBy: string | null;
  /** Who wrote what it does now (`ruleReaches`): its maker, or whoever changed it since. */
  author: string | null;
  /** The viewer wrote what it does now: a family rule runs on their private accounts too. */
  mine: boolean;
  canEdit: boolean;
}

export interface RuleCandidate {
  id: string;
  accountId: string;
  date: string;
  rawDescription: string;
  payee: string;
  amountCents: number;
  categoryId: string | null;
  categorizedBy: string;
  isTransfer: boolean;
  isExcluded: boolean;
  tags: string[];
  needsReview: boolean;
  isSplit: boolean;
  userModifiedAt: Date | null;
  transferPairId: string | null;
  /** The row's version when read: applying a rule refuses rows that changed since (split parts included). */
  version: number;
  /** A split row's parts, in order (a split rule compares them). */
  splitParts: PlannedPart[];
}

/** Rules the caller can see: every family rule + their own personal rules. What of them: `ruleAsSeen`. */
export function visibleRulesWhere(auth: AuthContext) {
  return and(eq(rules.householdId, auth.user.householdId), or(eq(rules.scope, "family"), eq(rules.ownerUserId, auth.user.id)));
}

type RuleRow = typeof rules.$inferSelect;

/**
 * A rule as the caller may know it (`seen`: every account they can see, archived ones too), or null for one they never hear of. A
 * family rule's filter may name another member's private account, one that was shared when the rule was made: that account isn't
 * named, counted or hinted at, and a rule on such accounts alone is left out, since it does nothing the caller can see. Only its own
 * maker or author is told that there is more to the filter.
 */
export function ruleAsSeen<T extends Pick<RuleRow, "scope" | "conditions" | "createdByUserId" | "writtenByUserId">>(
  auth: AuthContext,
  rule: T,
  seen: ReadonlySet<string>,
): (T & { elsewhere: boolean }) | null {
  const ids = rule.conditions.accountIds ?? [];
  const known = ids.filter((id) => seen.has(id));
  if (known.length === ids.length) return { ...rule, elsewhere: false };
  const own = rule.scope === "personal" || [rule.createdByUserId, rule.writtenByUserId].includes(auth.user.id);
  if (!known.length && !own) return null;
  return { ...rule, conditions: { ...rule.conditions, accountIds: known }, elsewhere: own };
}

/** Every account the caller can see, archived ones too: what `ruleAsSeen` goes by. */
export async function accountsSeen(auth: AuthContext): Promise<Set<string>> {
  return new Set((await listAccessibleAccounts(auth, "all", { includeArchived: true })).map((a) => a.id));
}

export function canEditRule(auth: AuthContext, r: { scope: string; ownerUserId: string | null; createdByUserId: string | null }) {
  if (r.scope === "personal") return r.ownerUserId === auth.user.id;
  return isAdmin(auth) || r.createdByUserId === auth.user.id;
}

/** Recent transactions on accounts the caller can see (DAL-filtered), newest first. */
export async function loadRuleCandidates(auth: AuthContext, accounts: AccessibleAccount[]): Promise<RuleCandidate[]> {
  if (!accounts.length) return [];
  const household = await db.query.households.findFirst({ where: eq(households.id, auth.user.householdId), columns: { timezone: true } });
  const since = addDays(todayISO(household?.timezone ?? "UTC"), -RULE_LOOKBACK_DAYS);
  const rows = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      date: transactions.date,
      rawDescription: transactions.rawDescription,
      payee: transactions.payee,
      amountCents: transactions.amountCents,
      categoryId: transactions.categoryId,
      categorizedBy: transactions.categorizedBy,
      isTransfer: transactions.isTransfer,
      isExcluded: transactions.isExcluded,
      tags: transactions.tags,
      needsReview: transactions.needsReview,
      isSplit: transactions.isSplit,
      userModifiedAt: transactions.userModifiedAt,
      transferPairId: transactions.transferPairId,
      version: transactions.version,
    })
    .from(transactions)
    .where(and(inArray(transactions.accountId, accounts.map((a) => a.id)), gte(transactions.date, since)))
    .orderBy(desc(transactions.date), desc(transactions.createdAt));
  const parts = await loadSplitParts(
    db,
    rows.filter((r) => r.isSplit).map((r) => r.id),
  );
  return rows.map((r) => ({
    ...r,
    splitParts: (parts.get(r.id) ?? []).map((p) => ({ categoryId: p.categoryId ?? "", amountCents: p.amountCents })),
  }));
}

export function matchesRule(
  rule: RuleOwnership & { conditions: RuleConditions },
  t: RuleCandidate,
  account: AccessibleAccount | undefined,
): boolean {
  if (!account || !ruleReaches(rule, { ownerUserId: account.createdByUserId, shared: account.visibility === "shared" })) return false;
  return ruleMatches(rule.conditions, { accountId: t.accountId, amountCents: t.amountCents, description: t.rawDescription }, t.payee);
}

export interface RulesPageData {
  rules: RuleView[];
  categoryOptions: CategoryOption[];
  categoryLabels: Record<string, string>;
  /** Archived ones only name what a rule already filters on. */
  accounts: { id: string; name: string; visibility: "personal" | "shared"; mine: boolean; editable: boolean; archived: boolean }[];
  lookbackDays: number;
}

export async function getRulesPageData(auth: AuthContext): Promise<RulesPageData> {
  const creator = alias(users, "creator");
  const author = alias(users, "author");
  const [rows, everyAccount, catalog] = await Promise.all([
    db
      .select({ rule: rules, createdBy: creator.displayName, author: author.displayName })
      .from(rules)
      .leftJoin(creator, eq(creator.id, rules.createdByUserId))
      .leftJoin(author, eq(author.id, sql`coalesce(${rules.writtenByUserId}, ${rules.createdByUserId})`))
      .where(visibleRulesWhere(auth))
      .orderBy(asc(rules.priority), asc(rules.createdAt)),
    listAccessibleAccounts(auth, "all", { includeArchived: true }),
    getCategoryCatalog(auth),
  ]);
  const accounts = everyAccount.filter((a) => !a.isArchived);
  const seen = new Set(everyAccount.map((a) => a.id));
  const candidates = await loadRuleCandidates(auth, accounts);
  const accById = new Map(accounts.map((a) => [a.id, a]));
  return {
    rules: rows.flatMap(({ rule: r, createdBy, author }) => {
      const shown = ruleAsSeen(auth, r, seen);
      if (!shown) return [];
      const matches = candidates.filter((t) => matchesRule(r, t, accById.get(t.accountId)));
      return {
        id: r.id,
        name: r.name,
        scope: r.scope,
        isEnabled: r.isEnabled,
        stopProcessing: r.stopProcessing,
        conditions: shown.conditions,
        elsewhere: shown.elsewhere,
        actions: r.actions,
        visibleMatches: matches.length,
        newestMatch: matches[0]?.date ?? null,
        createdBy,
        author,
        mine: (r.writtenByUserId ?? r.createdByUserId) === auth.user.id,
        canEdit: canEditRule(auth, r),
      };
    }),
    categoryOptions: catalog.categoryOptions,
    // The rows a preview may list are among these.
    categoryLabels: labelsFor(catalog, [...rows.map((r) => r.rule.actions), ...candidates.map((t) => t.categoryId)]),
    accounts: everyAccount.map((a) => ({
      id: a.id,
      name: a.customName || a.name,
      visibility: a.visibility,
      mine: a.createdByUserId === auth.user.id,
      editable: hasAccess(a.accessLevel, "editor"),
      archived: a.isArchived,
    })),
    lookbackDays: RULE_LOOKBACK_DAYS,
  };
}

