import "server-only";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { addDays, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { paperlessLinks, paystubs, transactions, type PaystubSource } from "@/lib/db/schema";
import {
  beforeHistory,
  byEmployer,
  deferredIn,
  DEPOSIT_WINDOW,
  expectedW2,
  matchDeposits,
  PAYROLL_LIMITS,
  retirementStatus,
  samePaystub,
  stubGaps,
  type DepositCandidate,
  type ExpectedW2,
  type RetirementStatus,
  type StubGap,
  type StubPeriod,
} from "@/lib/finance/paystubs";
import { yearLimits } from "@/lib/finance/contributions";
import { unaccountedCents, type PaystubDepositLine, type PaystubField, type PaystubFigures } from "@/lib/import/paystub";
import { sumCents, type Cents } from "@/lib/money";
import { getContributionSettings } from "./contributions";
import { accountDigitsOf, depositSplitOf, earningsOf, figuresOf, figureValues, type PaystubRow } from "./paystub-rows";

export { depositSplitOf, earningsOf, figuresOf, figureValues };

/**
 * Reads for the Paystubs page. A paystub is only ever read by the person who added it (whatever
 * their household role); deposits are matched in the accounts that person can see.
 */

/** The caller's own paystub, or null (another person's is never read). */
export async function ownPaystub(auth: AuthContext, id: string): Promise<PaystubRow | null> {
  const row = await db.query.paystubs.findFirst({
    where: and(eq(paystubs.id, id), eq(paystubs.ownerUserId, auth.user.id), eq(paystubs.householdId, auth.user.householdId)),
  });
  return row ?? null;
}

/** One part of the net pay and the deposit it became (null when no deposit in your accounts matches). */
export interface PaystubDeposit {
  amountCents: Cents;
  /** The account's last digits as the stub prints them. */
  last4: string | null;
  match: { transactionId: string; date: ISODate; accountName: string } | null;
  /** No match, and none to expect: the account's history here starts after the pay date. */
  beforeHistory: boolean;
}

export interface PaystubView {
  id: string;
  source: PaystubSource;
  title: string | null;
  employer: string;
  payDate: ISODate;
  periodStart: ISODate | null;
  periodEnd: ISODate | null;
  figures: PaystubFigures;
  /** gross − net − tracked deductions (0 = adds up; null without gross or net). */
  unaccountedCents: Cents | null;
  /** Taxes withheld this period: federal, state, local, Social Security, Medicare, other. */
  withheldCents: Cents;
  /** Where the stub says the net pay went (empty: one deposit of the net pay, or not printed). */
  depositSplit: PaystubDepositLine[];
  deposits: PaystubDeposit[];
  /** No deposit matched, and your bank accounts' history here starts after the pay date. */
  beforeHistory: boolean;
  /** Another of your stubs has the same pay date and net pay: one of them is probably a second copy. */
  duplicate: boolean;
}

export interface EmployerYear {
  employer: string;
  stubs: PaystubView[];
  w2: ExpectedW2 | null;
  gaps: StubGap[];
  retirement: RetirementStatus | null;
}

/** One of your saved stubs, any year: to spot a file or Paperless document that is already here. */
export interface KnownPaystub extends StubPeriod {
  id: string;
  sourceRef: string | null;
  employer: string;
  payDate: ISODate;
  net: Cents | null;
  /** Its earnings lines are kept (they weren't before the pay history). */
  hasEarnings: boolean;
}

export interface PaystubsPageData {
  year: number;
  years: number[];
  employers: EmployerYear[];
  /** Totals over the year's stubs (this period's figures added up). */
  totals: { gross: Cents; net: Cents; withheld: Cents; count: number };
  /** Every stub you saved, newest first: the same file is read again, the same pay is skipped. */
  known: KnownPaystub[];
  paperless: PaperlessLinkView | null;
}

export interface PaperlessLinkView {
  baseUrl: string;
  tagName: string;
  lastCheckedAt: string | null;
}

const WITHHELD: PaystubField[] = ["federal", "state", "local", "socialSecurity", "medicare", "otherTax"];

export const withheldOf = (f: PaystubFigures): Cents => sumCents(WITHHELD.map((k) => f[k].current ?? 0));

export async function getPaperlessLinkView(auth: AuthContext): Promise<PaperlessLinkView | null> {
  const link = await db.query.paperlessLinks.findFirst({ where: eq(paperlessLinks.userId, auth.user.id) });
  return link ? { baseUrl: link.baseUrl, tagName: link.tagName, lastCheckedAt: link.lastCheckedAt?.toISOString() ?? null } : null;
}

/** The caller's own paystubs paid in a year. */
async function stubsInYear(auth: AuthContext, year: number): Promise<PaystubRow[]> {
  return db
    .select()
    .from(paystubs)
    .where(
      and(
        eq(paystubs.ownerUserId, auth.user.id),
        eq(paystubs.householdId, auth.user.householdId),
        gte(paystubs.payDate, `${year}-01-01`),
        lte(paystubs.payDate, `${year}-12-31`),
      ),
    )
    .orderBy(asc(paystubs.payDate), asc(paystubs.createdAt));
}

/** Withholding on the caller's own stubs in a year (for the Taxes page). */
export async function withheldInYear(auth: AuthContext, year: number): Promise<{ withheld: Cents; count: number }> {
  const rows = await stubsInYear(auth, year);
  return { withheld: sumCents(rows.map((r) => withheldOf(figuresOf(r)))), count: rows.length };
}

export async function getPaystubsPageData(auth: AuthContext, q: { year: number; defaultYear: number; today: ISODate }): Promise<PaystubsPageData> {
  const [rows, yearRows, refRows, paperless, accounts] = await Promise.all([
    stubsInYear(auth, q.year),
    db
      .selectDistinct({ y: sql<number>`extract(year from ${paystubs.payDate})::int` })
      .from(paystubs)
      .where(and(eq(paystubs.ownerUserId, auth.user.id), eq(paystubs.householdId, auth.user.householdId))),
    db
      .select({
        id: paystubs.id,
        sourceRef: paystubs.sourceRef,
        employer: paystubs.employer,
        payDate: paystubs.payDate,
        net: paystubs.netCents,
        gross: paystubs.grossCents,
        periodStart: paystubs.periodStart,
        periodEnd: paystubs.periodEnd,
        grossYtd: paystubs.ytdGrossCents,
        untaxed: paystubs.untaxedCents,
        hasEarnings: sql<boolean>`${paystubs.earnings} is not null`,
      })
      .from(paystubs)
      .where(and(eq(paystubs.ownerUserId, auth.user.id), eq(paystubs.householdId, auth.user.householdId)))
      .orderBy(desc(paystubs.payDate)),
    getPaperlessLinkView(auth),
    listAccessibleAccounts(auth, "all", { includeArchived: true }),
  ]);

  // Deposits: inflows into the caller's accounts around the year's pay dates. An account's digits
  // (its mask, a number in its name) let a stub's "XXXXXX1234" find it.
  const accountName = new Map(accounts.map((a) => [a.id, a.customName || a.name]));
  const accountDigits = new Map(accounts.map((a) => [a.id, accountDigitsOf(a)]));
  // Pay is in the household's currency: an account in another one never holds the same amount.
  const depositAccounts = accounts.filter((a) => !a.foreign && ["checking", "savings", "cash", "investment", "other_asset"].includes(a.accountClass)).map((a) => a.id);
  let candidates: DepositCandidate[] = [];
  if (rows.length && depositAccounts.length) {
    const from = addDays(rows[0].payDate as ISODate, -DEPOSIT_WINDOW.before);
    const to = addDays(rows[rows.length - 1].payDate as ISODate, DEPOSIT_WINDOW.after);
    candidates = (
      await db
        .select({
          id: transactions.id,
          date: transactions.date,
          accountId: transactions.accountId,
          amountCents: transactions.amountCents,
          isTransfer: transactions.isTransfer,
        })
        .from(transactions)
        .where(
          and(
            inArray(transactions.accountId, depositAccounts),
            gte(transactions.date, from),
            lte(transactions.date, to),
            sql`${transactions.amountCents} > 0`,
            eq(transactions.isExcluded, false),
          ),
        )
    ).map((t) => ({ ...t, date: t.date as ISODate, accountDigits: accountDigits.get(t.accountId) ?? [] }));
  }

  // A pay date before the bank accounts' history here has no deposit to find.
  const bankAccounts = accounts.filter((a) => !a.foreign && ["checking", "savings", "cash"].includes(a.accountClass)).map((a) => a.id);
  const firstDates =
    rows.length && bankAccounts.length
      ? await db
          .select({ accountId: transactions.accountId, first: sql<string>`min(${transactions.date})::text` })
          .from(transactions)
          .where(inArray(transactions.accountId, bankAccounts))
          .groupBy(transactions.accountId)
      : [];
  const firstOf = new Map(firstDates.map((f) => [f.accountId, f.first as ISODate]));
  const banks = bankAccounts.map((id) => ({ digits: accountDigits.get(id) ?? [], first: firstOf.get(id) ?? null }));

  // Money moved between the household's own accounts is pay only where a stub names that account.
  const taken = new Set<string>();
  const views: PaystubView[] = rows.map((r, i) => {
    const figures = figuresOf(r);
    const depositSplit = depositSplitOf(r);
    const deposits = matchDeposits(figures.net.current, r.payDate as ISODate, depositSplit, candidates, taken);
    for (const d of deposits) if (d.found) taken.add(d.found.id);
    const key = (x: PaystubRow) => ({ payDate: x.payDate, net: x.netCents, gross: x.grossCents });
    return {
      id: r.id,
      source: r.source,
      title: r.title,
      employer: r.employer,
      payDate: r.payDate as ISODate,
      periodStart: (r.periodStart as ISODate | null) ?? null,
      periodEnd: (r.periodEnd as ISODate | null) ?? null,
      figures,
      unaccountedCents: unaccountedCents(figures),
      withheldCents: withheldOf(figures),
      depositSplit,
      deposits: deposits.map((d) => ({
        amountCents: d.amountCents,
        last4: d.last4,
        match: d.found ? { transactionId: d.found.id, date: d.found.date, accountName: accountName.get(d.found.accountId) ?? "Account" } : null,
        beforeHistory: !d.found && beforeHistory(r.payDate as ISODate, d.last4, banks),
      })),
      beforeHistory: !deposits.some((d) => d.found) && beforeHistory(r.payDate as ISODate, null, banks),
      duplicate: rows.some((o, j) => j !== i && samePaystub(key(r), key(o))),
    };
  });

  const jobs = byEmployer(views);
  const deferred = sumCents(jobs.map((g) => deferredIn(g.stubs)));
  const plain = PAYROLL_LIMITS[q.year]?.deferral;
  const limitCents = plain === undefined ? null : yearLimits(q.year, await getContributionSettings(auth), deferred > plain).deferral;
  const employers: EmployerYear[] = jobs.map((g) => ({
    employer: g.employer,
    stubs: [...g.stubs].reverse(),
    w2: expectedW2(g.stubs),
    gaps: stubGaps(g.stubs),
    retirement: retirementStatus(g.stubs, { limitCents, elsewhereCents: deferred - deferredIn(g.stubs) }),
  }));

  const thisYear = Number(q.today.slice(0, 4));
  const years = [...new Set([...yearRows.map((y) => Number(y.y)), q.defaultYear, q.year])].filter((y) => y <= thisYear).sort((a, b) => b - a);
  return {
    year: q.year,
    years,
    employers,
    totals: {
      gross: sumCents(views.map((v) => v.figures.gross.current ?? 0)),
      net: sumCents(views.map((v) => v.figures.net.current ?? 0)),
      withheld: sumCents(views.map((v) => v.withheldCents)),
      count: views.length,
    },
    known: refRows.map((r) => ({ ...r, payDate: r.payDate as ISODate })),
    paperless,
  };
}

/** The caller's paystubs for "Export my data": figures only, no other member's. */
export async function paystubsForExport(auth: AuthContext) {
  const rows = await db
    .select()
    .from(paystubs)
    .where(and(eq(paystubs.ownerUserId, auth.user.id), eq(paystubs.householdId, auth.user.householdId)))
    .orderBy(asc(paystubs.payDate));
  return rows.map((r) => ({
    source: r.source,
    title: r.title,
    employer: r.employer,
    payDate: r.payDate,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    figures: figuresOf(r),
    depositSplit: depositSplitOf(r),
    earnings: earningsOf(r),
  }));
}
