import { z } from "zod";
import type { ISODate, ISOMonth } from "@/lib/dates";
import type { CategoryGroupKind } from "@/lib/db/schema/enums";
import { sumCents, type Cents } from "@/lib/money";
import { SCOPES } from "@/lib/scope";
import { itemFlow, rowIdentity, UNCATEGORIZED_KEY, viewAmount, type CategoryInfo, type FlowView, type ReportPeriod } from "./reports";
import { isFeeTag } from "./fees";

/**
 * Reports → Custom (plain module: the builder in the browser and the server both use it). A definition picks
 * accounts, categories, merchants and tags ("only these" or "all but these"), what to measure (spending, income or
 * savings, the same rule as every report) and how to group. With no filters and grouped by category it is the
 * Categories report. Tags: a line with two tags counts under both, so tag rows can add to more than the total;
 * `tax:` tags are the Taxes page's and stay out.
 */

export const CUSTOM_GROUPS = ["category", "group", "merchant", "account", "tag", "month"] as const;
export type CustomGroup = (typeof CUSTOM_GROUPS)[number];
export const CUSTOM_GROUP_LABELS: Record<CustomGroup, string> = {
  category: "Category",
  group: "Category group",
  merchant: "Merchant",
  account: "Account",
  tag: "Tag",
  month: "Month",
};

export const CUSTOM_PERIODS = ["month", "12m", "24m", "ytd", "year"] as const satisfies readonly ReportPeriod[];
export const FILTER_DIMENSIONS = ["accounts", "categories", "merchants", "tags"] as const;
export type FilterDimension = (typeof FILTER_DIMENSIONS)[number];

/** Lists are capped so a definition (and a saved report) stays small. */
export const FILTER_MAX = 100;
const value = z.string().trim().min(1).max(200);
const filterList = z.object({ mode: z.enum(["only", "except"]), values: z.array(value).max(FILTER_MAX) });
export type FilterList = z.infer<typeof filterList>;

export const customDefinitionSchema = z.object({
  view: z.enum(["spending", "income", "savings"]),
  period: z.enum(CUSTOM_PERIODS),
  groupBy: z.enum(CUSTOM_GROUPS),
  accounts: filterList,
  categories: filterList,
  merchants: filterList,
  tags: filterList,
});
export type CustomDefinition = z.infer<typeof customDefinitionSchema>;

/** A saved report also keeps which accounts it reads (the scope it was saved in; always "family" for family reports). */
export const savedReportDefinitionSchema = customDefinitionSchema.extend({ scope: z.enum(SCOPES) });
export type SavedReportDefinition = z.infer<typeof savedReportDefinitionSchema>;

/** A watchlist: the report's total over its period against a target, either a ceiling or an amount to reach. */
export const watchTargetSchema = z.object({
  cents: z.number().int().positive().max(100_000_000_000),
  direction: z.enum(["under", "reach"]),
});
export type WatchTarget = z.infer<typeof watchTargetSchema>;

const NONE: FilterList = { mode: "only", values: [] };
export const DEFAULT_CUSTOM: CustomDefinition = {
  view: "spending",
  period: "12m",
  groupBy: "category",
  accounts: NONE,
  categories: NONE,
  merchants: NONE,
  tags: NONE,
};

/** The definition in the address (`?r=`), or the default when it is missing or doesn't parse. */
export function parseCustomDefinition(raw: string | null | undefined): CustomDefinition {
  if (!raw) return DEFAULT_CUSTOM;
  try {
    const json: unknown = JSON.parse(raw);
    // The address leaves out what is the default (see encodeCustomDefinition).
    const parsed = customDefinitionSchema.safeParse(json && typeof json === "object" ? { ...DEFAULT_CUSTOM, ...json } : json);
    return parsed.success ? normalizeDefinition(parsed.data) : DEFAULT_CUSTOM;
  } catch {
    return DEFAULT_CUSTOM;
  }
}

/** Repeats dropped, values sorted, tags lowercased; an empty list is always "only" (no filter). */
export function normalizeDefinition(d: CustomDefinition): CustomDefinition {
  const list = (f: FilterList, lower = false): FilterList => {
    const values = [...new Set(f.values.map((v) => (lower ? v.toLowerCase() : v)))].sort();
    return values.length ? { mode: f.mode, values } : NONE;
  };
  return {
    ...d,
    accounts: list(d.accounts),
    categories: list(d.categories),
    merchants: list(d.merchants),
    tags: list({ ...d.tags, values: d.tags.values.filter((t) => !isKeyTag(t)) }, true),
  };
}

/** For the address: only what differs from the default, so links stay short. A saved report's scope isn't part of it. */
export function encodeCustomDefinition(d: CustomDefinition): string {
  const n = normalizeDefinition(d);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(DEFAULT_CUSTOM) as (keyof CustomDefinition)[]) {
    if (JSON.stringify(n[k]) !== JSON.stringify(DEFAULT_CUSTOM[k])) out[k] = n[k];
  }
  return JSON.stringify(out);
}

export function hasFilters(d: CustomDefinition): boolean {
  return FILTER_DIMENSIONS.some((k) => d[k].values.length > 0);
}

export const isTaxTag = (t: string) => t.trim().toLowerCase().startsWith("tax:");
/** Tags that decide something (a tax line, a fee) rather than group spending: never report rows. */
const isKeyTag = (t: string) => isTaxTag(t) || isFeeTag(t);

/** The tags a report counts: lowercased, without `tax:` or `fee:` ones, each once. */
export function reportTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().toLowerCase()).filter((t) => t && !isKeyTag(t)))];
}

// -------------------------------------------------------------------------------------------------
// Running a definition
// -------------------------------------------------------------------------------------------------

/** One line (a charge, or one part of a split charge) as the report reads it. */
export interface CustomItem {
  transactionId: string;
  date: ISODate;
  accountId: string;
  categoryId: string | null;
  amountCents: Cents;
  merchantKey: string;
  payee: string;
  tags: string[];
}

export interface CustomContext {
  kindOf: (categoryId: string | null) => CategoryGroupKind | null;
  category: (categoryId: string) => CategoryInfo | undefined;
  accountName: (accountId: string) => string;
  months: ISOMonth[];
}

export const NO_TAG_KEY = "tag:none";

export interface CustomRow {
  key: string;
  label: string;
  total: Cents;
  /** Lines counted. */
  count: number;
  /** False for another member's pooled personal categories: their lines are never listed. */
  drill: boolean;
}

export interface CustomReport {
  rows: CustomRow[];
  /** Every line once, whatever the grouping. */
  total: Cents;
  count: number;
  /** Grouped by tag and some line has two or more: rows add to more than the total. */
  overlaps: boolean;
}

/** A line passes when it meets every filter. */
export function matches(def: CustomDefinition, item: CustomItem): boolean {
  const test = (f: FilterList, has: (v: string) => boolean) => !f.values.length || (f.mode === "only" ? f.values.some(has) : !f.values.some(has));
  return (
    test(def.accounts, (v) => v === item.accountId) &&
    test(def.categories, (v) => (v === UNCATEGORIZED_KEY ? item.categoryId === null : v === item.categoryId)) &&
    test(def.merchants, (v) => v === item.merchantKey) &&
    test(def.tags, (v) => item.tags.includes(v))
  );
}

/**
 * What a line adds to the definition's measure, or null when it isn't part of it or doesn't pass. An uncategorized
 * line adds nothing to the other side (money in is no spending), so it isn't counted or listed there.
 */
export function measure(def: CustomDefinition, item: CustomItem, ctx: CustomContext): Cents | null {
  if (!matches(def, item)) return null;
  const amount = viewAmount(def.view as FlowView, ctx.kindOf(item.categoryId), itemFlow(item.amountCents));
  return amount === 0 ? null : amount;
}

/** The rows a line counts under: one, or one per tag. */
export function rowKeys(def: CustomDefinition, item: CustomItem, ctx: CustomContext): { key: string; label: string; drill: boolean }[] {
  const cat = () => rowIdentity(item.categoryId, item.categoryId ? ctx.category(item.categoryId) : undefined);
  switch (def.groupBy) {
    case "category": {
      const id = cat();
      return [{ key: id.key, label: id.label, drill: !id.masked }];
    }
    case "group": {
      const id = cat();
      return [{ key: `group:${id.groupKey}`, label: id.groupLabel, drill: !id.masked }];
    }
    case "merchant":
      return [{ key: `merchant:${item.merchantKey}`, label: item.payee, drill: true }];
    case "account":
      return [{ key: `account:${item.accountId}`, label: ctx.accountName(item.accountId), drill: true }];
    case "tag":
      return item.tags.length ? item.tags.map((t) => ({ key: `tag:${t}`, label: `#${t}`, drill: true })) : [{ key: NO_TAG_KEY, label: "No tag", drill: true }];
    case "month": {
      const m = item.date.slice(0, 7);
      return [{ key: `month:${m}`, label: m, drill: true }];
    }
  }
}

export function customReport(def: CustomDefinition, items: CustomItem[], ctx: CustomContext): CustomReport {
  const rows = new Map<string, CustomRow>();
  if (def.groupBy === "month") for (const m of ctx.months) rows.set(`month:${m}`, { key: `month:${m}`, label: m, total: 0, count: 0, drill: true });
  let total = 0;
  let count = 0;
  let overlaps = false;
  for (const item of items) {
    const amount = measure(def, item, ctx);
    if (amount === null) continue;
    total += amount;
    count++;
    const keys = rowKeys(def, item, ctx);
    if (keys.length > 1) overlaps = true;
    for (const k of keys) {
      const row = rows.get(k.key) ?? { ...k, total: 0, count: 0 };
      row.total += amount;
      row.count++;
      // A pooled row stays undrillable whatever else lands in it.
      row.drill = row.drill && k.drill;
      rows.set(k.key, row);
    }
  }
  const list = [...rows.values()].filter((r) => def.groupBy === "month" || r.count > 0);
  if (def.groupBy === "month") list.sort((a, b) => a.key.localeCompare(b.key));
  else list.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  return { rows: list, total, count, overlaps };
}

/** The lines behind one row, newest first, with what each adds to the measure. */
export function drillItems(
  def: CustomDefinition,
  items: CustomItem[],
  ctx: CustomContext,
  key: string,
): { item: CustomItem; amount: Cents }[] | null {
  const out: { item: CustomItem; amount: Cents }[] = [];
  for (const item of items) {
    const amount = measure(def, item, ctx);
    if (amount === null) continue;
    const hit = rowKeys(def, item, ctx).find((k) => k.key === key);
    if (!hit) continue;
    if (!hit.drill) return null;
    out.push({ item, amount });
  }
  return out.sort((a, b) => b.item.date.localeCompare(a.item.date) || b.amount - a.amount);
}

export const sumRows = (r: CustomReport) => sumCents(r.rows.map((x) => x.total));
