import { and, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { hasAccess, listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { addDays, todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { households, transactions } from "@/lib/db/schema";
import type { AccountClass } from "@/lib/db/schema/enums";
import { countsInCashFlow } from "@/lib/finance/cash-flow";
import type { Scope } from "@/lib/scope";
import { getCategoryCatalog } from "./transactions";

/** How many merchants the palette lists (the most used over the last year). */
const MERCHANT_LIMIT = 200;
/** Providers with nothing to fetch: hand-kept accounts and the retired Teller. */
const NOT_SYNCED = new Set(["manual", "teller"]);

export interface PaletteData {
  accounts: { id: string; name: string; accountClass: AccountClass; institution: string | null }[];
  categories: { id: string; name: string; groupName: string }[];
  /** Payees seen in the last year, most used first. */
  merchants: { name: string; count: number }[];
  /** Connections the person may sync now (editor on one of their accounts here); never their names. */
  syncable: string[];
  /** The person can add a transaction to an account here. */
  canAdd: boolean;
  /** Transactions here waiting for review that the person can act on. */
  reviewCount: number;
}

/**
 * What the Ctrl/Cmd+K palette lists, in the current scope: only accounts the person can see, the
 * categories they may pick, and payees from those accounts.
 */
export async function getPaletteData(auth: AuthContext, scope: Scope): Promise<PaletteData> {
  const accessible = (await listAccessibleAccounts(auth, scope)).filter((a) => !a.isHidden);
  const { categoryOptions } = await getCategoryCatalog(auth);
  const categories = categoryOptions.map((c) => ({ id: c.id, name: c.name, groupName: c.groupName }));
  const editable = accessible.filter((a) => hasAccess(a.accessLevel, "editor"));
  const base: PaletteData = {
    accounts: accessible.map((a) => ({ id: a.id, name: a.customName || a.name, accountClass: a.accountClass, institution: a.institutionName })),
    categories,
    merchants: [],
    syncable: [...new Set(editable.filter((a) => !NOT_SYNCED.has(a.provider)).map((a) => a.connectionId))],
    canAdd: editable.length > 0,
    reviewCount: 0,
  };
  if (!accessible.length) return base;

  const household = await db.query.households.findFirst({ where: eq(households.id, auth.user.householdId) });
  const since = addDays(todayISO(household?.timezone ?? "UTC"), -365);
  const ids = accessible.map((a) => a.id);
  const key = sql<string>`coalesce(${transactions.merchantKey}, lower(${transactions.payee}))`;
  // Waiting for review = what Quick review would show: accounts that count in cash flow.
  const reviewIds = (editable.length ? editable : accessible).filter(countsInCashFlow).map((a) => a.id);
  const [merchants, [waiting]] = await Promise.all([
    db
      .select({ name: sql<string>`mode() within group (order by ${transactions.payee})`, count: count() })
      .from(transactions)
      .where(and(inArray(transactions.accountId, ids), gte(transactions.date, since)))
      .groupBy(key)
      .orderBy(desc(count()))
      .limit(MERCHANT_LIMIT),
    reviewIds.length
      ? db
          .select({ n: count() })
          .from(transactions)
          .where(and(inArray(transactions.accountId, reviewIds), eq(transactions.needsReview, true), eq(transactions.isExcluded, false)))
      : Promise.resolve([{ n: 0 }]),
  ]);
  return {
    ...base,
    merchants: merchants.filter((m) => m.name?.trim()).map((m) => ({ name: m.name, count: Number(m.count) })),
    reviewCount: editable.length ? Number(waiting?.n ?? 0) : 0,
  };
}
