import { z } from "zod";

/**
 * A property account's details (plain module: browser + server). Kept in `accounts.metadata.property`
 * of manual real-estate accounts.
 */

export const DEFAULT_MONTHLY_LIMIT = 40;
export const MAX_MONTHLY_LIMIT = 1000;
/** The monthly job re-values a property once its last estimate is this old. */
export const REVALUE_AFTER_DAYS = 30;
/** After a failed lookup the monthly job waits this long before trying that property again. */
export const RETRY_AFTER_DAYS = 7;

export const propertyEstimateSchema = z.object({
  date: z.string(),
  cents: z.number().int(),
  lowCents: z.number().int().nullable(),
  highCents: z.number().int().nullable(),
});

export const propertyInfoSchema = z.object({
  address: z.string().max(300),
  /** Re-value it every month from RentCast. */
  autoValue: z.boolean(),
  last: propertyEstimateSchema.nullish(),
  error: z.string().max(300).nullish(),
  errorDate: z.string().nullish(),
});

export type PropertyInfo = z.infer<typeof propertyInfoSchema>;
export type PropertyEstimate = z.infer<typeof propertyEstimateSchema>;

/** The household's RentCast setup as members see it (never the key). */
export interface ValuationUsage {
  configured: boolean;
  limit: number;
  /** Lookups taken this month (household time). */
  used: number;
}

export function propertyOf(metadata: unknown): PropertyInfo | null {
  const raw = (metadata as { property?: unknown } | null | undefined)?.property;
  const parsed = propertyInfoSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Zillow's own address search (opened by the person; Zillow doesn't allow automated reading). */
export function zillowUrl(address: string): string {
  return `https://www.zillow.com/homes/${encodeURIComponent(address.trim().replace(/\s+/g, "-"))}_rb/`;
}

/** Redfin has no address URL to link to, so this searches for the address on redfin.com. */
export function redfinSearchUrl(address: string): string {
  return `https://duckduckgo.com/?q=${encodeURIComponent(`${address.trim()} site:redfin.com`)}`;
}
