import { z } from "zod";
import type { RuleActions, RuleConditions } from "@/lib/db/schema/types";
import { regexProblem } from "./regex";
import { planRuleSplit, RULE_SPLIT_MAX_PARTS, ruleSplitCategoryIds, sameParts, type PlannedPart } from "./rule-split";

/**
 * Rule builder contract (plain module: client builder, server actions, preview and retroactive
 * runs all validate the same way).
 */

const MAX_CENTS = 1_000_000_000_00;

export const ruleConditionsSchema = z
  .object({
    payee: z
      .object({
        op: z.enum(["contains", "equals", "starts_with", "regex"]),
        value: z.string().trim().min(1, "Enter text to match").max(200),
        caseSensitive: z.boolean().optional(),
      })
      .optional(),
    amountMinCents: z.number().int().min(0).max(MAX_CENTS).nullable().optional(),
    amountMaxCents: z.number().int().min(0).max(MAX_CENTS).nullable().optional(),
    direction: z.enum(["inflow", "outflow"]).optional(),
    accountIds: z.array(z.uuid()).max(50).optional(),
  })
  .superRefine((c, ctx) => {
    if (!c.payee && c.amountMinCents == null && c.amountMaxCents == null && !c.direction && !c.accountIds?.length) {
      ctx.addIssue({ code: "custom", message: "Add at least one condition." });
    }
    if (c.amountMinCents != null && c.amountMaxCents != null && c.amountMinCents > c.amountMaxCents) {
      ctx.addIssue({ code: "custom", path: ["amountMaxCents"], message: "The maximum is below the minimum." });
    }
    if (c.payee?.op === "regex") {
      const problem = regexProblem(c.payee.value);
      if (problem) ctx.addIssue({ code: "custom", path: ["payee", "value"], message: problem });
    }
  });

export const ruleSplitSchema = z
  .discriminatedUnion("mode", [
    z.object({
      mode: z.literal("percent"),
      parts: z
        .array(z.object({ categoryId: z.uuid("Pick a category for each part"), bps: z.number().int().min(1).max(9999) }))
        .min(2, "A split needs at least two parts")
        .max(RULE_SPLIT_MAX_PARTS),
    }),
    z.object({
      mode: z.literal("fixed"),
      parts: z
        .array(z.object({ categoryId: z.uuid("Pick a category for each part"), cents: z.number().int().min(1).max(MAX_CENTS) }))
        .min(1, "Add an amount")
        .max(RULE_SPLIT_MAX_PARTS - 1),
      restCategoryId: z.uuid("Pick a category for the rest"),
    }),
  ])
  .superRefine((s, ctx) => {
    if (s.mode === "percent" && s.parts.reduce((n, p) => n + p.bps, 0) !== 10_000) {
      ctx.addIssue({ code: "custom", message: "The percentages must add up to 100%." });
    }
    const ids = ruleSplitCategoryIds(s);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Give each part its own category." });
  });

export const ruleActionsSchema = z
  .object({
    setPayee: z.string().trim().min(1).max(120).optional(),
    setCategoryId: z.uuid().optional(),
    split: ruleSplitSchema.optional(),
    setTransfer: z.boolean().optional(),
    setExcluded: z.boolean().optional(),
    addTags: z
      .array(z.string().trim().toLowerCase().min(1).max(40))
      .max(10)
      .optional(),
    markReviewed: z.boolean().optional(),
  })
  .superRefine((a, ctx) => {
    if (!a.setPayee && !a.setCategoryId && !a.split && a.setTransfer === undefined && a.setExcluded === undefined && !a.addTags?.length && !a.markReviewed) {
      ctx.addIssue({ code: "custom", message: "Add at least one action." });
    }
    if (a.setCategoryId && a.setTransfer) ctx.addIssue({ code: "custom", message: "A transfer has no category — pick one or the other." });
    if (a.split && a.setCategoryId) ctx.addIssue({ code: "custom", message: "Set one category or a split, not both." });
    if (a.split && a.setTransfer) ctx.addIssue({ code: "custom", message: "A transfer isn't split — pick one or the other." });
  });

export const ruleDraftSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Name the rule").max(80),
  scope: z.enum(["family", "personal"]),
  isEnabled: z.boolean(),
  stopProcessing: z.boolean(),
  conditions: ruleConditionsSchema,
  actions: ruleActionsSchema,
});

export type RuleDraft = z.input<typeof ruleDraftSchema>;

/** Who a rule belongs to, as far as where it runs goes. */
export interface RuleOwnership {
  scope: "family" | "personal";
  ownerUserId: string | null;
  createdByUserId: string | null;
  writtenByUserId: string | null;
}

/**
 * The accounts a rule runs on: a personal rule its owner's, a family rule the shared ones and the private ones of the person who
 * last wrote it (`writtenByUserId`, else its maker). Never another member's private accounts: a rule can exclude, rename or
 * recategorize what it matches, and what it did there would tell its author what is on them.
 */
export function ruleReaches(rule: RuleOwnership, account: { ownerUserId: string | null; shared: boolean }): boolean {
  if (rule.scope === "family" && account.shared) return true;
  const writer = rule.scope === "personal" ? rule.ownerUserId : (rule.writtenByUserId ?? rule.createdByUserId);
  return writer !== null && account.ownerUserId === writer;
}

/** Drop empty optional fields so stored JSON stays minimal. */
export function cleanConditions(c: z.output<typeof ruleConditionsSchema>): RuleConditions {
  const out: RuleConditions = {};
  if (c.payee) out.payee = { op: c.payee.op, value: c.payee.value, ...(c.payee.caseSensitive ? { caseSensitive: true } : {}) };
  if (c.amountMinCents != null) out.amountMinCents = c.amountMinCents;
  if (c.amountMaxCents != null) out.amountMaxCents = c.amountMaxCents;
  if (c.direction) out.direction = c.direction;
  if (c.accountIds?.length) out.accountIds = [...new Set(c.accountIds)];
  return out;
}

export function cleanActions(a: z.output<typeof ruleActionsSchema>): RuleActions {
  const out: RuleActions = {};
  if (a.setPayee) out.setPayee = a.setPayee;
  if (a.setCategoryId) out.setCategoryId = a.setCategoryId;
  if (a.split) {
    out.split =
      a.split.mode === "percent"
        ? { mode: "percent", parts: a.split.parts.map((p) => ({ categoryId: p.categoryId, bps: p.bps })) }
        : { mode: "fixed", parts: a.split.parts.map((p) => ({ categoryId: p.categoryId, cents: p.cents })), restCategoryId: a.split.restCategoryId };
  }
  if (a.setTransfer !== undefined) out.setTransfer = a.setTransfer;
  if (a.setExcluded !== undefined) out.setExcluded = a.setExcluded;
  if (a.addTags?.length) out.addTags = [...new Set(a.addTags)];
  if (a.markReviewed) out.markReviewed = true;
  return out;
}

export interface RuleTarget {
  payee: string;
  amountCents: number;
  categoryId: string | null;
  categorizedBy: string;
  isTransfer: boolean;
  isExcluded: boolean;
  tags: string[];
  needsReview: boolean;
  isSplit: boolean;
  /** A split row's parts, in order (empty otherwise). */
  splitParts: PlannedPart[];
}

export interface RulePatch {
  payee?: string;
  categoryId?: string | null;
  categorizedBy?: "rule";
  isTransfer?: boolean;
  transferUserSet?: boolean;
  isExcluded?: boolean;
  tags?: string[];
  needsReview?: boolean;
  /** New split parts (the row becomes split, its own category cleared); the caller writes them. */
  split?: PlannedPart[];
}

/**
 * What applying the rule's actions to an existing row would change (empty = nothing, so a second run changes
 * nothing). Split rows keep their category and never become a transfer; a split rule re-splits only a row a rule split
 * before, and never a transfer. A fixed split larger than the charge puts it in the rest's category and asks for a review.
 */
export function ruleEffect(row: RuleTarget, a: RuleActions): RulePatch {
  const patch: RulePatch = {};
  let flag = false;
  if (a.setPayee && a.setPayee !== row.payee) patch.payee = a.setPayee;
  if (a.setCategoryId && !row.isSplit && a.setCategoryId !== row.categoryId) {
    patch.categoryId = a.setCategoryId;
    patch.categorizedBy = "rule";
  }
  if (a.split && !row.isTransfer) {
    const o = planRuleSplit(a.split, row.amountCents);
    if (o.kind === "split") {
      if (row.isSplit ? row.categorizedBy === "rule" && !sameParts(row.splitParts, o.parts) : true) {
        patch.split = o.parts;
        patch.categorizedBy = "rule";
      }
    } else if (!row.isSplit && o.categoryId !== row.categoryId) {
      patch.categoryId = o.categoryId;
      patch.categorizedBy = "rule";
      flag = o.review;
    }
  }
  if (a.setTransfer !== undefined && a.setTransfer !== row.isTransfer && !(a.setTransfer && row.isSplit)) {
    patch.isTransfer = a.setTransfer;
    patch.transferUserSet = true;
  }
  if (a.setExcluded !== undefined && a.setExcluded !== row.isExcluded) patch.isExcluded = a.setExcluded;
  if (a.addTags?.length) {
    const merged = [...new Set([...row.tags, ...a.addTags])];
    if (merged.length !== row.tags.length) patch.tags = merged;
  }
  const settles = !!(a.markReviewed || patch.categoryId || patch.split || patch.isTransfer);
  if (flag) patch.needsReview = true;
  else if (settles && row.needsReview) patch.needsReview = false;
  return patch;
}

export const OP_LABEL: Record<NonNullable<RuleConditions["payee"]>["op"], string> = {
  contains: "contains",
  equals: "is exactly",
  starts_with: "starts with",
  regex: "matches pattern",
};
