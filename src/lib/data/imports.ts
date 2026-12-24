import "server-only";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { hasAccess, listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { importBatches, importProfiles, users, type AccountClass } from "@/lib/db/schema";
import type { ImportMapping } from "@/lib/db/schema/types";
import type { DateFormat, Delimiter } from "@/lib/import/csv";
import { LIABILITY_CLASSES } from "./reports";
import { getCategoryCatalog, type CategoryOption } from "./transactions";

export interface ImportAccountOption {
  id: string;
  name: string;
  accountClass: AccountClass;
  currency: string;
  visibility: "personal" | "shared";
  provider: string;
  isLiability: boolean;
  /** Last digits of the account number (guesses which file goes where). */
  mask: string | null;
}

export interface ImportProfileView {
  id: string;
  name: string;
  kind: "transactions" | "balances";
  accountId: string | null;
  mapping: ImportMapping;
  dateFormat: DateFormat;
  amountMode: "single" | "debit_credit";
  invertAmounts: boolean;
  hasHeader: boolean;
  delimiter: Delimiter;
  decimalComma: boolean;
}

export interface ImportBatchView {
  id: string;
  /** "plan": a retirement plan's statements (daily balances and holdings, plus their rows). */
  kind: "transactions" | "balances" | "plan";
  fileName: string | null;
  accountName: string | null;
  totalRows: number;
  importedRows: number;
  /** Transactions from bank alert emails it confirmed (they stay when it's undone). */
  confirmedRows: number;
  skippedRows: number;
  createdAt: Date;
  undoneAt: Date | null;
  byName: string;
  mine: boolean;
}

/** Accounts the caller may import into (editor or owner). */
export async function listImportAccounts(auth: AuthContext): Promise<ImportAccountOption[]> {
  const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: false });
  return accounts
    .filter((a) => hasAccess(a.accessLevel, "editor") && !a.isHidden)
    .map((a) => ({
      id: a.id,
      name: a.customName || a.name,
      accountClass: a.accountClass,
      currency: a.currency,
      visibility: a.visibility,
      provider: a.provider,
      isLiability: LIABILITY_CLASSES.has(a.accountClass),
      mask: a.mask,
    }));
}

export async function listImportProfiles(auth: AuthContext): Promise<ImportProfileView[]> {
  const rows = await db
    .select()
    .from(importProfiles)
    .where(and(eq(importProfiles.householdId, auth.user.householdId), eq(importProfiles.ownerUserId, auth.user.id)))
    .orderBy(importProfiles.name);
  return rows.map((p) => {
    const o = p.options as { kind?: "transactions" | "balances"; decimalComma?: boolean };
    return {
      id: p.id,
      name: p.name,
      kind: o.kind ?? "transactions",
      accountId: p.accountId,
      mapping: p.mapping,
      dateFormat: p.dateFormat as DateFormat,
      amountMode: p.amountMode === "debit_credit" ? "debit_credit" : "single",
      invertAmounts: p.invertAmounts,
      hasHeader: p.hasHeader,
      delimiter: p.delimiter as Delimiter,
      decimalComma: !!o.decimalComma,
    };
  });
}

/**
 * Import history: the caller's own runs, plus other members' runs into shared accounts the caller
 * can see. Runs into someone's personal account (or across several accounts) stay private to them.
 */
export async function listImportBatches(auth: AuthContext, limit = 50): Promise<ImportBatchView[]> {
  const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: true });
  const merged = await listAccessibleAccounts(auth, "all", { includeArchived: true, includeMerged: true });
  const names = new Map(merged.map((a) => [a.id, a.customName || a.name]));
  const sharedIds = accounts.filter((a) => a.visibility === "shared").map((a) => a.id);
  const rows = await db
    .select({ b: importBatches, byName: users.displayName })
    .from(importBatches)
    .innerJoin(users, eq(users.id, importBatches.userId))
    .where(
      and(
        eq(importBatches.householdId, auth.user.householdId),
        or(eq(importBatches.userId, auth.user.id), sharedIds.length ? inArray(importBatches.accountId, sharedIds) : undefined),
      ),
    )
    .orderBy(desc(importBatches.createdAt))
    .limit(limit);
  return rows.map(({ b, byName }) => ({
    id: b.id,
    kind: b.kind === "balances" ? "balances" : b.kind === "plan" ? "plan" : "transactions",
    fileName: b.fileName,
    accountName: b.accountId ? (names.get(b.accountId) ?? "An account you can't see") : "Several accounts",
    totalRows: b.totalRows,
    importedRows: b.importedRows,
    confirmedRows: Array.isArray((b.details as { confirmed?: unknown } | null)?.confirmed) ? (b.details as { confirmed: unknown[] }).confirmed.length : 0,
    skippedRows: b.skippedRows,
    createdAt: b.createdAt,
    undoneAt: b.undoneAt,
    byName,
    mine: b.userId === auth.user.id,
  }));
}

export interface ImportPageData {
  accounts: ImportAccountOption[];
  categoryOptions: CategoryOption[];
  profiles: ImportProfileView[];
  recent: ImportBatchView[];
}

export async function getImportPageData(auth: AuthContext): Promise<ImportPageData> {
  const [accounts, catalog, profiles, recent] = await Promise.all([
    listImportAccounts(auth),
    getCategoryCatalog(auth),
    listImportProfiles(auth),
    listImportBatches(auth, 5),
  ]);
  return { accounts, categoryOptions: catalog.categoryOptions, profiles, recent };
}
