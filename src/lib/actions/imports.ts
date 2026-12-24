"use server";

import { and, eq, gte, inArray, isNull, like, lte, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AuthorizationError,
  getHousehold,
  hasAccess,
  listAccessibleAccounts,
  recheckActiveAccounts,
  requireAccountAccess,
  requireSession,
  type AuthContext,
} from "@/lib/auth/dal";
import { sha256Hex } from "@/lib/crypto";
import { LIABILITY_CLASSES } from "@/lib/data/reports";
import { addDays, diffDays, todayISO } from "@/lib/dates";
import { db, type Tx } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { accountBalanceSnapshots, accounts, categories, importBatches, importProfiles, rules, transactionAliases, transactions } from "@/lib/db/schema";
import { alertsWaitAgain, applyAgain } from "@/lib/email/ingest";
import { confirmableAlert, EMAIL_BALANCE_SOURCE, isEmailAlertRow, type ConfirmedAlert } from "@/lib/email/plan";
import { categorize, loadCategorizationContext } from "@/lib/finance/categorize";
import type { PlannedPart } from "@/lib/finance/rule-split";
import { insertPlannedSplits } from "@/lib/finance/splits";
import { normalizeMerchant } from "@/lib/finance/merchant";
import { afterLedgerSave } from "@/lib/finance/after-save";
import { clearDerivedOn, DERIVED_SOURCE, STATEMENT_SOURCE } from "@/lib/finance/balance-history";
import { lockAccounts } from "@/lib/finance/entry-balance";
import { handOverShared, lockAccountGroups } from "@/lib/finance/merge";
import { entryMovesBalance } from "@/lib/finance/manual-entries";
import {
  daysToOthers,
  followsStatements,
  IMPORT_SOURCE,
  recordStatementBalances,
  removeStatementBalances,
  replacedByFile,
  undoImportBalances,
  type BalanceDetails,
  type Replaced,
  type StatementDetails,
} from "@/lib/finance/statement-balance";
import { releasePartners } from "@/lib/finance/transfers";
import { PRICED_SOURCE } from "@/lib/finance/plan-history";
import { PLAN_BATCH_KIND, removePlanDays, type PlanBatchDetails } from "@/lib/finance/plan-import";
import {
  futureDatedProblem,
  importBalanceRowSchema,
  importTxPayloadSchema,
  importTxRowSchema,
  MAX_IMPORT_ROWS,
  profileSchema,
  statementClosesSchema,
  type ImportProfileInput,
  type ImportTxRow,
} from "@/lib/import/csv";
import { rowOccurrences, separateStatements } from "@/lib/import/overlap";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

/** A bank date and a synced date for the same purchase can differ by a few days. */
const DUPLICATE_WINDOW_DAYS = 3;
const INSERT_CHUNK = 500;
const fileNameSchema = z.string().trim().max(200).nullable();

function done() {
  revalidatePath("/transactions");
  revalidatePath("/accounts");
  revalidatePath("/accounts/coverage");
  revalidatePath("/overview");
  revalidatePath("/budget");
  revalidatePath("/import");
  revalidatePath("/settings/data");
}

async function editableAccounts(auth: AuthContext) {
  const accounts = await listAccessibleAccounts(auth, "all", { includeArchived: false });
  return new Map(accounts.filter((a) => hasAccess(a.accessLevel, "editor")).map((a) => [a.id, a]));
}

/** Every row must target an account the caller may edit and use a category they may assign. */
/** The household's today, for rows and closings dated after it. */
async function importToday(auth: AuthContext) {
  return todayISO((await getHousehold(auth.user.householdId)).timezone);
}

async function validateTxRows(auth: AuthContext, rows: ImportTxRow[]) {
  const future = futureDatedProblem(rows.map((r) => r.date), await importToday(auth));
  if (future) throw new UserFacingError(future);
  const accounts = await editableAccounts(auth);
  for (const id of new Set(rows.map((r) => r.accountId))) {
    if (!accounts.has(id)) throw new AuthorizationError("You can only import into accounts you can edit.");
  }
  const catIds = [...new Set(rows.map((r) => r.categoryId).filter((c): c is string => !!c))];
  if (catIds.length) {
    const cats = await db
      .select({ id: categories.id, scope: categories.scope, owner: categories.ownerUserId })
      .from(categories)
      .where(and(eq(categories.householdId, auth.user.householdId), inArray(categories.id, catIds)));
    const ok = new Set(cats.filter((c) => c.scope === "family" || c.owner === auth.user.id).map((c) => c.id));
    if (catIds.some((id) => !ok.has(id))) throw new AuthorizationError("Unknown category in the import.");
  }
  return accounts;
}

export interface DuplicateMatch {
  date: string;
  payee: string;
  imported: boolean;
  /** Set (in the browser) when the twin is a row of another file in the same multi-file import. */
  file?: string;
  /**
   * The twin was recorded from a bank alert email and no statement has confirmed it yet: importing
   * this row confirms it (`commitTransactionsImportAction`'s `confirm`) instead of adding it again.
   */
  alertId?: string;
}

/** What an account already holds over the dates of the rows headed for it. */
export interface ImportCoverage {
  accountId: string;
  from: string;
  to: string;
  existing: number;
  /** Not from an import: synced from a provider, recorded from an alert email or entered by hand. */
  synced: number;
  imported: number;
}

async function findCoverage(rows: ImportTxRow[]): Promise<ImportCoverage[]> {
  const ranges = new Map<string, { from: string; to: string }>();
  for (const r of rows) {
    const cur = ranges.get(r.accountId);
    if (!cur) ranges.set(r.accountId, { from: r.date, to: r.date });
    else {
      if (r.date < cur.from) cur.from = r.date;
      if (r.date > cur.to) cur.to = r.date;
    }
  }
  const out: ImportCoverage[] = [];
  for (const [accountId, { from, to }] of ranges) {
    const [c] = await db
      .select({
        existing: sql<number>`count(*)::int`,
        synced: sql<number>`(count(*) filter (where ${transactions.importBatchId} is null))::int`,
        imported: sql<number>`(count(*) filter (where ${transactions.importBatchId} is not null))::int`,
      })
      .from(transactions)
      .where(and(eq(transactions.accountId, accountId), gte(transactions.date, from), lte(transactions.date, to)));
    out.push({ accountId, from, to, existing: Number(c?.existing ?? 0), synced: Number(c?.synced ?? 0), imported: Number(c?.imported ?? 0) });
  }
  return out;
}

/** A PDF statement import's closing date: stored with it, else its newest row (older imports). */
const BATCH_CLOSING_SQL = sql<string | null>`case when lower(coalesce(${importBatches.fileName}, '')) like '%.pdf'
  then coalesce(${importBatches.details}->>'closing', ${importBatches.details}->>'to') end`;

/**
 * Pair each file row with at most one existing transaction in the same account: same amount,
 * dated within a few days (the same description that day first, then the exact date and the same
 * merchant). Each existing row matches once, so a file with two identical coffees against one
 * already-synced coffee flags only one. Rows of a PDF statement never match rows of a separate
 * statement (`separateStatements`). `known` = the rows of earlier imports and of alert emails that were
 * compared on these days: a file row that stays new beside them is one more, whatever its id says.
 */
async function findDuplicates(rows: ImportTxRow[], closing: string | null): Promise<{ matches: (DuplicateMatch | null)[]; known: string[] }> {
  const result: (DuplicateMatch | null)[] = rows.map(() => null);
  const known: string[] = [];
  const byAccount = new Map<string, number[]>();
  rows.forEach((r, i) => byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), i]));
  for (const [accountId, idx] of byAccount) {
    const dates = idx.map((i) => rows[i].date).sort();
    const existing = await db
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        externalId: transactions.externalId,
        status: transactions.status,
        date: transactions.date,
        amountCents: transactions.amountCents,
        rawDescription: transactions.rawDescription,
        payee: transactions.payee,
        merchantKey: transactions.merchantKey,
        importBatchId: transactions.importBatchId,
        statementClosing: BATCH_CLOSING_SQL,
      })
      .from(transactions)
      .leftJoin(importBatches, eq(importBatches.id, transactions.importBatchId))
      .where(
        and(
          eq(transactions.accountId, accountId),
          gte(transactions.date, addDays(dates[0], -DUPLICATE_WINDOW_DAYS)),
          lte(transactions.date, addDays(dates.at(-1)!, DUPLICATE_WINDOW_DAYS)),
        ),
      );
    const byAmount = new Map<number, typeof existing>();
    for (const e of existing) byAmount.set(e.amountCents, [...(byAmount.get(e.amountCents) ?? []), e]);
    const days = new Set(idx.map((i) => `${rows[i].date}|${rows[i].amountCents}`));
    for (const e of existing) if (e.externalId.startsWith("csv:") && days.has(`${e.date}|${e.amountCents}`)) known.push(e.id);
    for (const e of existing) if (isEmailAlertRow(e.externalId) && !e.importBatchId) known.push(e.id);
    const used = new Set<string>();
    // The same row first, then exact dates, so a looser match never steals another row's twin.
    for (const pass of ["same", "exact", "near"] as const) {
      for (const i of idx) {
        if (result[i]) continue;
        const r = rows[i];
        const key = normalizeMerchant(r.description).key;
        const candidates = (byAmount.get(r.amountCents) ?? []).filter((e) => {
          if (used.has(e.id) || separateStatements(e.statementClosing, closing)) return false;
          const gap = Math.abs(diffDays(e.date, r.date));
          if (pass === "same") return gap === 0 && e.rawDescription.toLowerCase() === r.description.toLowerCase();
          return pass === "exact" ? gap === 0 : gap <= DUPLICATE_WINDOW_DAYS;
        });
        if (!candidates.length) continue;
        const best =
          candidates.find((e) => e.merchantKey === key) ??
          candidates.sort((a, b) => Math.abs(diffDays(a.date, r.date)) - Math.abs(diffDays(b.date, r.date)))[0];
        used.add(best.id);
        result[i] = { date: best.date, payee: best.payee, imported: !!best.importBatchId, ...(confirmableAlert(best, r) ? { alertId: best.id } : {}) };
      }
    }
  }
  return { matches: result, known };
}

/**
 * What became of the alerts since the preview, under the accounts' lock: a row whose alert was deleted is added like any other, and
 * one whose alert came meanwhile (in no preview: `known`) confirms it, as the preview would have offered.
 */
async function settleAlerts(trx: Tx, rows: ImportTxRow[], confirm: { id: string; row: ImportTxRow }[], known: ReadonlySet<string>) {
  const wanted = new Set(confirm.map((c) => c.id));
  const there = wanted.size ? await trx.select({ id: transactions.id }).from(transactions).where(inArray(transactions.id, [...wanted])) : [];
  const left = new Set(there.map((t) => t.id));
  const confirming = confirm.filter((c) => left.has(c.id));
  let adding = [...rows, ...confirm.filter((c) => !left.has(c.id)).map((c) => c.row)];
  if (adding.length) {
    const dates = adding.map((r) => r.date).sort();
    const alerts = (
      await trx
        .select()
        .from(transactions)
        .where(
          and(
            inArray(transactions.accountId, [...new Set(adding.map((r) => r.accountId))]),
            like(transactions.externalId, "email:%"),
            isNull(transactions.importBatchId),
            gte(transactions.date, addDays(dates[0], -DUPLICATE_WINDOW_DAYS)),
            lte(transactions.date, addDays(dates.at(-1)!, DUPLICATE_WINDOW_DAYS)),
          ),
        )
    ).filter((t) => !known.has(t.id) && !wanted.has(t.id));
    for (const alert of alerts) {
      const gap = (r: ImportTxRow) => Math.abs(diffDays(r.date, alert.date));
      const [row] = adding.filter((r) => confirmableAlert(alert, r)).sort((a, b) => gap(a) - gap(b));
      if (!row) continue;
      adding = adding.filter((r) => r !== row);
      confirming.push({ id: alert.id, row });
    }
  }
  return { adding, confirming };
}

/** Duplicate check before committing (the browser shows which rows will be skipped). */
export async function previewTransactionsImportAction(input: { rows: ImportTxRow[]; statementCloses?: string | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { rows } = importTxPayloadSchema.parse({ rows: input.rows });
    const closing = statementClosesSchema.parse(input.statementCloses ?? null);
    await validateTxRows(auth, rows);
    const [{ matches, known }, coverage] = await Promise.all([findDuplicates(rows, closing), findCoverage(rows)]);
    return { matches, known, duplicates: matches.filter(Boolean).length, coverage };
  });
}

/**
 * The balances printed on a statement that added up (PDF import), as printed: a card statement
 * shows what you owe as a positive number. They become real balances (`source = 'statement'`)
 * that the balance history is worked out from.
 */
const statementSchema = z
  .object({ accountId: z.uuid(), opening: importBalanceRowSchema.nullable(), closing: importBalanceRowSchema })
  .refine((s) => !s.opening || s.opening.date < s.closing.date, "The statement's opening date is after its closing date.");
export type StatementBalances = z.input<typeof statementSchema>;

const confirmListSchema = z
  .array(z.object({ id: z.uuid(), row: importTxRowSchema }))
  .max(MAX_IMPORT_ROWS)
  .refine((list) => new Set(list.map((c) => c.id)).size === list.length, "A transaction can be confirmed only once.");

const comparedSchema = z.array(z.uuid()).max(MAX_IMPORT_ROWS * 2);

/**
 * Import the rows the person chose. Rules and merchant memory run exactly as for synced rows; a
 * category from the file wins when it was mapped. Each row gets a stable id from its content, so
 * importing the same file twice never doubles anything. A statement's balances are recorded on
 * days that have no real balance yet (even when every row was already there); one the bank's statement email gave for
 * that day gives way to the statement itself, and Undo puts it back. A PDF statement's
 * closing date is kept with the import: its rows count on it in the balance checks, and an id that
 * a separate statement already holds moves to the next occurrence (`rowOccurrences`). So does one held
 * by a row the review compared this file with (`known`, and the `earlierBatches` of the same
 * multi-file import): a second identical purchase, or a duplicate the person ticked, is added.
 *
 * A row that matched a transaction recorded from a bank alert email (`DuplicateMatch.alertId`)
 * comes in `confirm` instead: that transaction becomes `reconciled` and part of this import (so its
 * statement's balance checks count it), takes the file's description, and its payee and category
 * follow that description unless a person edited it. Its date and amount stay. What it was before
 * is kept in `details.confirmed`, and Undo puts it back.
 *
 * `importId` (made by the browser) becomes the import's own id: sent again after a lost answer, an import already saved under
 * it is confirmed with its figures, never made twice.
 */
export async function commitTransactionsImportAction(input: {
  importId?: string;
  rows: ImportTxRow[];
  fileName: string | null;
  totalRows: number;
  statement?: StatementBalances | null;
  /** A PDF statement's closing date, also when its balances aren't recorded. */
  statementCloses?: string | null;
  /** File rows that confirm an alert row (`id`) rather than being added. */
  confirm?: { id: string; row: ImportTxRow }[];
  /** The preview's `known`: what it compared, so an alert that isn't in it came later. */
  known?: string[];
  /** Imports this multi-file import already made: its files were compared with each other. */
  earlierBatches?: string[];
}) {
  return runAction(async () => {
    const auth = await requireSession();
    const importId = z.uuid().optional().parse(input.importId);
    const statement = input.statement ? statementSchema.parse(input.statement) : null;
    const confirm = confirmListSchema.parse(input.confirm ?? []);
    const known = new Set(comparedSchema.parse(input.known ?? []));
    const earlier = new Set(comparedSchema.parse(input.earlierBatches ?? []));
    const { rows: chosen } =
      (statement || confirm.length) && !input.rows.length ? { rows: [] as ImportTxRow[] } : importTxPayloadSchema.parse({ rows: input.rows });
    const fileName = fileNameSchema.parse(input.fileName);
    const totalRows = z
      .number()
      .int()
      .min(chosen.length + confirm.length)
      .max(MAX_IMPORT_ROWS * 2)
      .parse(input.totalRows);
    const accounts = await validateTxRows(auth, [...chosen, ...confirm.map((c) => c.row)]);
    const statementAccount = statement ? accounts.get(statement.accountId) : null;
    if (statement && !statementAccount) throw new AuthorizationError("You can only import into accounts you can edit.");
    const closing = statement?.closing.date ?? statementClosesSchema.parse(input.statementCloses ?? null);
    if (closing && closing > (await importToday(auth))) {
      throw new UserFacingError("The statement closes in the future.");
    }
    const householdId = auth.user.householdId;
    const fileRows = [...chosen, ...confirm.map((c) => c.row)];
    const accountIds = [...new Set([...fileRows.map((r) => r.accountId), ...(statement ? [statement.accountId] : [])])];
    const dates = fileRows.map((r) => r.date).sort();
    const details = { accountIds, from: dates[0] ?? null, to: dates.at(-1) ?? null, ...(closing ? { closing } : {}) };

    const keys = fileRows.map((r) => normalizeMerchant(r.description).key);
    const ctx = await loadCategorizationContext(db, householdId, [...new Set(keys.filter(Boolean))]);
    const ruleHits = new Map<string, number>();

    const { batchId, imported, confirmed, balances } = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, householdId);
      if (importId) {
        // Under the household's lock, so a first try still running is waited for.
        const [before] = await trx
          .select()
          .from(importBatches)
          .where(and(eq(importBatches.id, importId), eq(importBatches.householdId, householdId), eq(importBatches.userId, auth.user.id)));
        if (before) {
          if (before.undoneAt) throw new UserFacingError("This file was imported and has been undone since.");
          const saved = before.details as { confirmed?: unknown[]; statement?: { dates?: unknown[] } };
          return {
            batchId: before.id,
            imported: before.importedRows,
            confirmed: saved.confirmed?.length ?? 0,
            balances: saved.statement?.dates?.length ?? 0,
          };
        }
      }
      await lockAccounts(trx, accountIds);
      await recheckActiveAccounts(trx, accountIds);
      const { adding: rows, confirming } = await settleAlerts(trx, chosen, confirm, known);
      // Ids of these rows' days held by rows these are known not to be (`rowOccurrences`).
      let taken: (id: string) => boolean = () => false;
      if (rows.length && (closing || known.size || earlier.size)) {
        const held = await trx
          .select({ externalId: transactions.externalId, id: transactions.id, batch: transactions.importBatchId, closing: BATCH_CLOSING_SQL })
          .from(transactions)
          .leftJoin(importBatches, eq(importBatches.id, transactions.importBatchId))
          .where(and(inArray(transactions.accountId, accountIds), gte(transactions.date, dates[0]), lte(transactions.date, dates.at(-1)!)));
        const byExternalId = new Map(held.map((h) => [h.externalId, h]));
        taken = (externalId) => {
          const h = byExternalId.get(externalId);
          return !!h && (known.has(h.id) || (!!h.batch && earlier.has(h.batch)) || separateStatements(h.closing, closing));
        };
      }
      const idFor = (fingerprint: string, n: number) => `csv:${sha256Hex(`${fingerprint}|${n}`).slice(0, 40)}`;
      const fingerprints = rows.map((r) => `${r.accountId}|${r.date}|${r.amountCents}|${r.description.toLowerCase()}`);
      const occurrence = rowOccurrences(fingerprints, idFor, taken);
      await setActor(trx, "import", auth.user.id);
      let batchDetails: Record<string, unknown> = details;
      const [batch] = await trx
        .insert(importBatches)
        .values({
          ...(importId ? { id: importId } : {}),
          householdId,
          userId: auth.user.id,
          accountId: accountIds.length === 1 ? accountIds[0] : null,
          kind: "transactions",
          fileName,
          totalRows,
          details,
        })
        .returning({ id: importBatches.id });

      // A rule's split (a category from the file wins over it), inserted after its row.
      const planned = new Map<string, { amountCents: number; parts: PlannedPart[] }>();
      const values = rows.map((r, i) => {
        const cat = categorize(ctx, { accountId: r.accountId, amountCents: r.amountCents, description: r.description });
        for (const id of cat.matchedRuleIds) ruleHits.set(id, (ruleHits.get(id) ?? 0) + 1);
        const fromFile = !!r.categoryId && !cat.isTransfer;
        const externalId = idFor(fingerprints[i], occurrence[i]);
        const split = fromFile ? null : cat.split;
        if (split) planned.set(`${r.accountId}|${externalId}`, { amountCents: r.amountCents, parts: split });
        return {
          householdId,
          accountId: r.accountId,
          externalId,
          date: r.date,
          amountCents: r.amountCents,
          currency: accounts.get(r.accountId)!.currency,
          rawDescription: r.description,
          payee: cat.payee,
          merchantKey: cat.merchantKey,
          categoryId: fromFile ? r.categoryId : cat.categoryId,
          isSplit: !!split,
          categorizedBy: fromFile ? ("provider" as const) : cat.categorizedBy,
          needsReview: fromFile ? false : cat.needsReview,
          providerCategory: r.categoryText,
          notes: r.notes,
          tags: cat.tags,
          isTransfer: cat.isTransfer,
          isExcluded: cat.isExcluded,
          status: "posted" as const,
          importBatchId: batch.id,
        };
      });

      let count = 0;
      const ruleSplits: { transactionId: string; amountCents: number; parts: PlannedPart[] }[] = [];
      for (let i = 0; i < values.length; i += INSERT_CHUNK) {
        const inserted = await trx
          .insert(transactions)
          .values(values.slice(i, i + INSERT_CHUNK))
          .onConflictDoNothing({ target: [transactions.accountId, transactions.externalId] })
          .returning({ id: transactions.id, accountId: transactions.accountId, externalId: transactions.externalId });
        count += inserted.length;
        for (const t of inserted) {
          const plan = planned.get(`${t.accountId}|${t.externalId}`);
          if (plan) ruleSplits.push({ transactionId: t.id, ...plan });
        }
      }
      await insertPlannedSplits(trx, ruleSplits);

      // Alert rows this file also lists: confirmed, not added again.
      const before: ConfirmedAlert[] = [];
      if (confirming.length) {
        const found = await trx
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.householdId, householdId),
              inArray(
                transactions.id,
                confirming.map((c) => c.id),
              ),
            ),
          )
          .for("update");
        const byId = new Map(found.map((t) => [t.id, t]));
        for (const { id, row } of confirming) {
          const tx = byId.get(id);
          // Confirmed by another import meanwhile (its account is the row's, which the caller may edit).
          if (!tx || !confirmableAlert(tx, row)) continue;
          const untouched = !tx.userModifiedAt;
          const cat = categorize(ctx, { accountId: tx.accountId, amountCents: tx.amountCents, description: row.description });
          const fromFile = !!row.categoryId && !cat.isTransfer;
          const categoryId = fromFile ? row.categoryId : cat.categoryId;
          await trx
            .update(transactions)
            .set({
              rawDescription: row.description,
              status: "reconciled",
              importBatchId: batch.id,
              updatedAt: new Date(),
              ...(untouched ? { payee: cat.payee, merchantKey: cat.merchantKey } : {}),
              // A split row keeps its parts (a category here would sit beside them).
              ...(untouched && !tx.isSplit && categoryId
                ? { categoryId, categorizedBy: fromFile ? ("provider" as const) : cat.categorizedBy, needsReview: fromFile ? false : cat.needsReview }
                : {}),
            })
            .where(eq(transactions.id, tx.id));
          if (untouched) for (const r of cat.matchedRuleIds) ruleHits.set(r, (ruleHits.get(r) ?? 0) + 1);
          before.push({
            id: tx.id,
            rawDescription: tx.rawDescription,
            payee: tx.payee,
            merchantKey: tx.merchantKey,
            categoryId: tx.categoryId,
            categorizedBy: tx.categorizedBy,
            needsReview: tx.needsReview,
          });
        }
        if (before.length) batchDetails = { ...batchDetails, confirmed: before };
      }

      // Statement balances (a liability's is negative), after the rows. On an account kept by hand they take the place of a nightly
      // copy and the balance follows; on others they go on days without a real balance.
      const anchors: string[] = [];
      if (statement && statementAccount) {
        const sign = LIABILITY_CLASSES.has(statementAccount.accountClass) ? -1 : 1;
        const points = [statement.opening, statement.closing].filter((p): p is NonNullable<typeof p> => !!p);
        let kept: Omit<StatementDetails, "accountId" | "dates"> = {};
        if (await followsStatements(trx, statementAccount)) {
          const { statement: { dates: days, ...rest }, drift } = await recordStatementBalances(
            trx,
            statement.accountId,
            points.map((p) => ({ date: p.date, cents: sign * p.balanceCents })),
          );
          anchors.push(...days);
          kept = rest;
          if (drift) batchDetails = { ...batchDetails, drift };
        } else {
          const existing = await trx
            .select({
              date: accountBalanceSnapshots.snapshotDate,
              source: accountBalanceSnapshots.source,
              cents: accountBalanceSnapshots.balanceCents,
              at: sql<string>`(extract(epoch from ${accountBalanceSnapshots.updatedAt}) * 1000000)::bigint::text`,
            })
            .from(accountBalanceSnapshots)
            .where(
              and(
                eq(accountBalanceSnapshots.accountId, statement.accountId),
                inArray(
                  accountBalanceSnapshots.snapshotDate,
                  points.map((p) => p.date),
                ),
              ),
            );
          const emailed = existing.filter((e) => e.source === EMAIL_BALANCE_SOURCE);
          const real = new Set(existing.filter((e) => e.source !== DERIVED_SOURCE && e.source !== EMAIL_BALANCE_SOURCE).map((e) => e.date));
          const fresh = points.filter((p) => !real.has(p.date));
          if (emailed.length) {
            await trx.delete(accountBalanceSnapshots).where(
              and(
                eq(accountBalanceSnapshots.accountId, statement.accountId),
                eq(accountBalanceSnapshots.source, EMAIL_BALANCE_SOURCE),
                inArray(
                  accountBalanceSnapshots.snapshotDate,
                  emailed.map((e) => e.date),
                ),
              ),
            );
            kept = { emailed: emailed.map((e) => ({ date: e.date, cents: e.cents, at: Number(e.at) })) };
          }
          if (fresh.length) {
            await clearDerivedOn(
              trx,
              statement.accountId,
              fresh.map((p) => p.date),
            );
            const saved = await trx
              .insert(accountBalanceSnapshots)
              .values(fresh.map((p) => ({ accountId: statement.accountId, snapshotDate: p.date, balanceCents: sign * p.balanceCents, source: STATEMENT_SOURCE })))
              .onConflictDoNothing().returning({ date: accountBalanceSnapshots.snapshotDate });
            anchors.push(...saved.map((p) => p.date));
          }
        }
        // Its printed balances as stored (a card's owed amount negative), for locking it in one click later.
        const stored = (p: { date: string; balanceCents: number }) => ({ date: p.date, cents: sign * p.balanceCents });
        batchDetails = {
          ...batchDetails,
          statement: {
            accountId: statement.accountId,
            dates: anchors,
            opening: statement.opening ? stored(statement.opening) : null,
            closing: stored(statement.closing),
            ...kept,
          },
        };
      }

      if (!count && !anchors.length && !before.length) {
        throw new UserFacingError(
          statement ? "Nothing new to import — every row and both balances are already there." : "Nothing new to import — every row is already there.",
        );
      }
      await trx
        .update(importBatches)
        .set({ importedRows: count, skippedRows: totalRows - count - before.length, details: batchDetails })
        .where(eq(importBatches.id, batch.id));
      for (const [id, hits] of ruleHits) {
        await trx
          .update(rules)
          .set({ matchCount: sql`${rules.matchCount} + ${hits}`, lastMatchedAt: new Date() })
          .where(eq(rules.id, id));
      }
      return { batchId: batch.id, imported: count, confirmed: before.length, balances: anchors.length };
    });

    const transfers = await afterLedgerSave(householdId, accountIds, imported ? addDays(dates[0], -DUPLICATE_WINDOW_DAYS) : null);
    done();
    return { batchId, imported, confirmed, skipped: totalRows - imported - confirmed, transfers, balances };
  });
}

const balancePayloadSchema = z.object({ accountId: z.uuid(), rows: z.array(importBalanceRowSchema).min(1).max(MAX_IMPORT_ROWS) });

/** How many of these days already have a recorded balance (synced, manual or imported). */
export async function previewBalancesImportAction(input: z.input<typeof balancePayloadSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = balancePayloadSchema.parse(input);
    await requireAccountAccess(auth, d.accountId, "editor");
    const future = futureDatedProblem(d.rows.map((r) => r.date), await importToday(auth));
    if (future) throw new UserFacingError(future);
    const dates = d.rows.map((r) => r.date).sort();
    const existing = await db
      .select({ date: accountBalanceSnapshots.snapshotDate, source: accountBalanceSnapshots.source })
      .from(accountBalanceSnapshots)
      .where(
        and(
          eq(accountBalanceSnapshots.accountId, d.accountId),
          gte(accountBalanceSnapshots.snapshotDate, dates[0]),
          lte(accountBalanceSnapshots.snapshotDate, dates.at(-1)!),
        ),
      );
    // Balances worked out from transactions give way to real ones.
    const have = new Set(existing.filter((e) => e.source !== DERIVED_SOURCE).map((e) => e.date));
    return { overlap: d.rows.filter((r) => have.has(r.date)).length };
  });
}

/**
 * Backfill daily balances for net-worth history. "keep" leaves days that already have a balance
 * alone; "replace" overwrites them and remembers the old values so undo can put them back.
 */
export async function commitBalancesImportAction(
  input: z.input<typeof balancePayloadSchema> & { mode: "keep" | "replace"; fileName: string | null; totalRows: number },
  saveId?: string,
) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const d = balancePayloadSchema.parse({ accountId: input.accountId, rows: input.rows });
    const mode = z.enum(["keep", "replace"]).parse(input.mode);
    const fileName = fileNameSchema.parse(input.fileName);
    const totalRows = z
      .number()
      .int()
      .min(d.rows.length)
      .max(MAX_IMPORT_ROWS * 10)
      .parse(input.totalRows);
    const { account } = await requireAccountAccess(auth, d.accountId, "editor");
    const future = futureDatedProblem(d.rows.map((r) => r.date), await importToday(auth));
    if (future) throw new UserFacingError(future);
    const unique = new Map(d.rows.map((r) => [r.date, r.balanceCents]));

    const result = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      await lockAccounts(trx, [d.accountId]);
      await recheckActiveAccounts(trx, [d.accountId]);
      const dates = [...unique.keys()].sort();
      const existing = await trx
        .select({
          date: accountBalanceSnapshots.snapshotDate,
          cents: accountBalanceSnapshots.balanceCents,
          source: accountBalanceSnapshots.source,
          at: sql<string>`(extract(epoch from ${accountBalanceSnapshots.updatedAt}) * 1000000)::bigint::text`,
        })
        .from(accountBalanceSnapshots)
        .where(
          and(
            eq(accountBalanceSnapshots.accountId, d.accountId),
            gte(accountBalanceSnapshots.snapshotDate, dates[0]),
            lte(accountBalanceSnapshots.snapshotDate, dates.at(-1)!),
          ),
        );
      const prev = new Map(existing.filter((e) => e.source !== DERIVED_SOURCE).map((e) => [e.date, e]));
      const inserted: string[] = [];
      const changed = mode === "replace" ? dates.filter((date) => prev.has(date) && prev.get(date)!.cents !== unique.get(date)) : [];
      const same = mode === "replace" ? dates.filter((date) => prev.get(date)?.cents === unique.get(date) && [IMPORT_SOURCE, STATEMENT_SOURCE, PRICED_SOURCE].includes(prev.get(date)!.source)) : [];
      // What they replace, and when that was recorded: Undo puts both back.
      const { replaced, drift } = entryMovesBalance(account)
        ? await replacedByFile(trx, d.accountId, dates[0], changed)
        : { replaced: Object.fromEntries(changed.map((date) => [date, [prev.get(date)!.cents, prev.get(date)!.source, Number(prev.get(date)!.at)] as Replaced])), drift: undefined };
      const fresh = dates.filter((date) => !prev.has(date));
      await clearDerivedOn(trx, d.accountId, fresh);
      for (let i = 0; i < fresh.length; i += INSERT_CHUNK) {
        const wrote = await trx
          .insert(accountBalanceSnapshots)
          .values(
            fresh.slice(i, i + INSERT_CHUNK).map((date) => ({ accountId: d.accountId, snapshotDate: date, balanceCents: unique.get(date)!, source: IMPORT_SOURCE })),
          )
          .onConflictDoNothing().returning({ date: accountBalanceSnapshots.snapshotDate });
        inserted.push(...wrote.map((r) => r.date));
      }
      for (const date of changed) {
        await trx
          .update(accountBalanceSnapshots)
          .set({ balanceCents: unique.get(date)!, source: IMPORT_SOURCE, updatedAt: sql`now()` })
          .where(and(eq(accountBalanceSnapshots.accountId, d.accountId), eq(accountBalanceSnapshots.snapshotDate, date)));
      }
      const written = inserted.length + Object.keys(replaced).length;
      if (!written) throw new UserFacingError("Nothing to import — every day already has this balance.");
      await trx
        .insert(importBatches)
        .values({
          householdId: auth.user.householdId,
          userId: auth.user.id,
          accountId: d.accountId,
          kind: "balances",
          fileName,
          totalRows,
          importedRows: written,
          skippedRows: totalRows - written,
          details: { inserted, replaced, writtenValues: Object.fromEntries(unique), ...(same.length ? { same } : {}), ...(drift ? { drift } : {}) },
        });
      return { written, inserted: inserted.length, replaced: Object.keys(replaced).length };
    });
    await afterLedgerSave(auth.user.householdId, [d.accountId], null);
    done();
    return result;
  });
}

/**
 * Undo one of your own imports: removes its transactions (or restores the balances it changed). Alert
 * rows it confirmed are kept and go back to unconfirmed, and alerts that had found their purchase in it are recorded themselves
 * (both `restored`). With `ifThere` an import that was never saved, or is
 * undone already, is no error: a file whose answer was lost, or an undo sent again.
 */
export async function undoImportAction(input: { id: string; ifThere?: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    // The import itself may still be running: its lock is waited for before looking.
    if (input.ifThere) await db.transaction((trx) => lockAccountGroups(trx, auth.user.householdId));
    const batch = await db.query.importBatches.findFirst({
      where: and(eq(importBatches.id, id), eq(importBatches.householdId, auth.user.householdId), eq(importBatches.userId, auth.user.id)),
    });
    if (input.ifThere && (!batch || batch.undoneAt)) return { removed: 0, restored: 0 };
    if (!batch) throw new AuthorizationError("That import isn't yours to undo.");
    if (batch.undoneAt) throw new UserFacingError("Already undone.");
    let removed = 0;
    let restored = 0;
    const alerts: { id: string; userId: string }[] = [];
    const affected = new Set<string>(batch.accountId ? [batch.accountId] : []);
    await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      const [current] = await trx.select({ undoneAt: importBatches.undoneAt, details: importBatches.details }).from(importBatches)
        .where(eq(importBatches.id, batch.id)).for("update");
      if (!current || current.undoneAt) throw new UserFacingError("This import is no longer available to undo.");
      const [held] = await trx.execute<{ n: string }>(sql`
        select ((select count(*) from transactions where import_batch_id = ${batch.id}::uuid and reconciliation_id is not null)
          + (select count(*) from reconciliations where import_batch_id = ${batch.id}::uuid))::text as n
      `);
      if (Number(held?.n ?? 0) > 0) {
        throw new UserFacingError("Rows of this import are in a locked statement. Unlock that statement first, then undo the import.");
      }
      // Every account the undo writes to, locked (for update, in id order) and still taking writes.
      const touched = await trx.selectDistinct({ id: transactions.accountId }).from(transactions).where(eq(transactions.importBatchId, batch.id));
      const statementAccount = (batch.details as { statement?: { accountId?: unknown } } | null)?.statement?.accountId;
      const undoAccounts = [
        ...new Set([
          ...(batch.accountId ? [batch.accountId] : []),
          ...touched.map((r) => r.id),
          ...(z.uuid().safeParse(statementAccount).success ? [statementAccount as string] : []),
        ]),
      ];
      await lockAccounts(trx, undoAccounts);
      await recheckActiveAccounts(trx, undoAccounts, {
        archived: "An account of this import is archived. Restore it first, then undo the import.",
        merged: "An account of this import is merged into another one now. Unmerge it first (Accounts, the menu of its “Also from” line), then undo the import.",
      });
      await setActor(trx, "import", auth.user.id);
      if (batch.kind === "balances") {
        if (!batch.accountId) throw new UserFacingError("This import has no account.");
        const { account } = await requireAccountAccess(auth, batch.accountId, "editor");
        // Read again under the lock: undoing another import may have changed what this one keeps.
        const details = current.details as BalanceDetails;
        let touched = [...(details.inserted ?? []), ...Object.keys(details.replaced ?? {})];
        if (touched.length && details.writtenValues) {
          const days = await trx.select().from(accountBalanceSnapshots)
            .where(and(eq(accountBalanceSnapshots.accountId, batch.accountId), inArray(accountBalanceSnapshots.snapshotDate, touched)))
            .orderBy(accountBalanceSnapshots.snapshotDate).for("update");
          const expected = details.writtenValues;
          // A day whose balance was typed, stated or estimated since isn't the file's any more: it stays. One another file changed isn't told apart.
          const own = days.filter((r) => r.source === IMPORT_SOURCE);
          if (own.some((r) => r.balanceCents !== expected[r.snapshotDate])) {
            throw new UserFacingError("Another balance file changed one of these days since. Undo that import first.");
          }
          touched = own.map((r) => r.snapshotDate);
        }
        if (entryMovesBalance(account)) {
          await undoImportBalances(trx, account.id, batch.id, new Set());
          removed += touched.length;
        } else {
          const inserted = details.inserted ?? [];
          for (let i = 0; i < inserted.length; i += INSERT_CHUNK) {
            const del = await trx
              .delete(accountBalanceSnapshots)
              .where(
                and(
                  eq(accountBalanceSnapshots.accountId, batch.accountId),
                  inArray(accountBalanceSnapshots.snapshotDate, inserted.slice(i, i + INSERT_CHUNK)),
                  eq(accountBalanceSnapshots.source, IMPORT_SOURCE),
                ),
              )
              .returning({ d: accountBalanceSnapshots.snapshotDate });
            removed += del.length;
          }
          for (const [date, [cents, source, at]] of Object.entries(details.replaced ?? {})) {
            await trx
              .update(accountBalanceSnapshots)
              .set({ balanceCents: cents, source, updatedAt: at ? new Date(at / 1000) : new Date() })
              .where(
                and(
                  eq(accountBalanceSnapshots.accountId, batch.accountId),
                  eq(accountBalanceSnapshots.snapshotDate, date),
                  eq(accountBalanceSnapshots.source, IMPORT_SOURCE),
                ),
              );
            removed++;
          }
          await daysToOthers(trx, batch.accountId, batch.id, touched);
        }
      } else {
        if (batch.kind === PLAN_BATCH_KIND && batch.accountId) {
          // A retirement plan's statements: their days of balances and holdings go too (`removed` counts transactions only).
          await requireAccountAccess(auth, batch.accountId, "editor");
          await removePlanDays(trx, batch.accountId, batch.id, (batch.details as { plan?: Partial<PlanBatchDetails> } | null)?.plan);
        }
        const rows = await trx
          .select({ id: transactions.id, accountId: transactions.accountId })
          .from(transactions)
          .where(eq(transactions.importBatchId, batch.id));
        for (const r of rows) affected.add(r.accountId);
        const editable = await editableAccounts(auth);
        const statement = (current.details as BalanceDetails | null)?.statement;
        if (rows.some((r) => !editable.has(r.accountId)) || (statement?.dates.length && !editable.has(statement.accountId))) {
          throw new AuthorizationError("You no longer have edit access to every account in this import.");
        }
        // Its rows that were matched to another feed's when their account was merged: unmerging doesn't bring them back.
        await trx.delete(transactionAliases).where(eq(transactionAliases.importBatchId, batch.id));
        const confirmed = (batch.details as { confirmed?: ConfirmedAlert[] } | null)?.confirmed ?? [];
        // The statement's balances go too (`removed` counts transactions only), and what followed them or counted its rows goes back.
        if (statement?.dates.length) affected.add(statement.accountId);
        const stays = new Set(confirmed.map((c) => c.id));
        const going = new Set(rows.filter((r) => !stays.has(r.id)).map((r) => r.id));
        const byHand = affected.size ? (await trx.select().from(accounts).where(inArray(accounts.id, [...affected]))).filter(entryMovesBalance).map((a) => a.id) : [];
        for (const accountId of byHand) await undoImportBalances(trx, accountId, batch.id, going);
        if (statement && !byHand.includes(statement.accountId)) await removeStatementBalances(trx, batch.id, statement);
        // Alert rows it confirmed stay, as they were: unconfirmed, with the alert's description, and
        // the payee and category they had unless a person has edited the row since.
        const kept = new Set<string>();
        if (confirmed.length) {
          const catIds = [...new Set(confirmed.map((c) => c.categoryId).filter((c): c is string => !!c))];
          const liveCats = new Set(
            catIds.length
              ? (await trx.select({ id: categories.id }).from(categories).where(inArray(categories.id, catIds))).map((c) => c.id)
              : [],
          );
          for (const c of confirmed) {
            const back = await trx
              .update(transactions)
              .set({ rawDescription: c.rawDescription, status: "posted", importBatchId: null, updatedAt: new Date() })
              .where(and(eq(transactions.id, c.id), eq(transactions.importBatchId, batch.id)))
              .returning({ isSplit: transactions.isSplit });
            if (!back.length) continue;
            kept.add(c.id);
            restored++;
            await trx
              .update(transactions)
              .set({
                payee: c.payee,
                merchantKey: c.merchantKey,
                // One a rule split since stays split; a category deleted since stays as the statement left it.
                ...(!back[0].isSplit && (!c.categoryId || liveCats.has(c.categoryId)) ? { categoryId: c.categoryId, categorizedBy: c.categorizedBy, needsReview: c.needsReview } : {}),
              })
              .where(and(eq(transactions.id, c.id), isNull(transactions.userModifiedAt)));
          }
        }
        const ids = rows.filter((r) => !kept.has(r.id)).map((r) => r.id);
        for (let i = 0; i < ids.length; i += INSERT_CHUNK) {
          // A bank feed of the account that matched one of these rows still has it: it becomes the feed's.
          const chunk = await handOverShared(trx, ids.slice(i, i + INSERT_CHUNK));
          if (!chunk.length) continue;
          // Partners of transfer pairs that are going away stop being (automatic) transfers.
          await releasePartners(trx, chunk);
          alerts.push(...(await alertsWaitAgain(trx, chunk)));
          const del = await trx.delete(transactions).where(inArray(transactions.id, chunk)).returning({ id: transactions.id });
          removed += del.length;
        }
      }
      await trx.update(importBatches).set({ undoneAt: new Date() }).where(eq(importBatches.id, batch.id));
    });
    await afterLedgerSave(auth.user.householdId, [...affected], null);
    restored += await applyAgain(alerts);
    done();
    return { removed, restored };
  });
}

/** Save (or overwrite by name) one of your column-mapping profiles. */
export async function saveImportProfileAction(input: ImportProfileInput) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = profileSchema.parse(input);
    if (d.accountId) await requireAccountAccess(auth, d.accountId, "editor");
    const values = {
      name: d.name,
      accountId: d.accountId,
      mapping: d.mapping,
      dateFormat: d.dateFormat,
      amountMode: d.amountMode,
      invertAmounts: d.invertAmounts,
      hasHeader: d.hasHeader,
      delimiter: d.delimiter,
      options: { kind: d.kind, decimalComma: d.decimalComma },
      updatedAt: new Date(),
    };
    const existing = await db.query.importProfiles.findFirst({
      where: and(eq(importProfiles.ownerUserId, auth.user.id), eq(importProfiles.householdId, auth.user.householdId), eq(importProfiles.name, d.name)),
    });
    let id: string;
    if (existing) {
      await db.update(importProfiles).set(values).where(eq(importProfiles.id, existing.id));
      id = existing.id;
    } else {
      const [row] = await db
        .insert(importProfiles)
        .values({ ...values, householdId: auth.user.householdId, ownerUserId: auth.user.id })
        .returning({ id: importProfiles.id });
      id = row.id;
    }
    revalidatePath("/import");
    revalidatePath("/settings/data");
    return { id };
  });
}

export async function deleteImportProfileAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const del = await db
      .delete(importProfiles)
      .where(and(eq(importProfiles.id, id), eq(importProfiles.ownerUserId, auth.user.id)))
      .returning({ id: importProfiles.id });
    if (!del.length) throw new AuthorizationError("That profile no longer exists.");
    revalidatePath("/import");
    revalidatePath("/settings/data");
    return null;
  });
}
