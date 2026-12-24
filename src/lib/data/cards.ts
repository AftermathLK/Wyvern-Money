// Cron-safe (no `server-only`): the books check reads cards as each person.
import { sql } from "drizzle-orm";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, diffDays, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { BUFFER_DAYS, cardDetailsOf, cardTotals, cardUseBps, cashBuffer, nextClosing, owedOn, usualClosingDay, type CardTotals, type CashBuffer } from "@/lib/finance/cards";
import { itemFlow, viewAmount } from "@/lib/finance/reports";
import { cashFlowAccounts } from "@/lib/finance/cash-flow";
import { sumCents, toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { CASH_CLASSES } from "./recurring";
import { getCategoryIndex, lineItemsSql } from "./reports";

/**
 * Accounts → Cards. Every figure is the card's own (its balance, its limit, its statements), so two people who share
 * a card see the same use. Cards and cash are the viewer's accounts in `scope` that aren't archived or hidden.
 */

/** Statement closings looked at for a card's usual closing day. */
const CLOSINGS = 12;

export interface CardView {
  id: string;
  name: string;
  institution: string | null;
  mask: string | null;
  currency: string;
  visibility: "personal" | "shared";
  balanceCents: Cents;
  owedCents: Cents;
  limitCents: Cents | null;
  /** bank = sent by the feed; typed = a person's; null = none known. */
  limitSource: "bank" | "typed" | null;
  useBps: number | null;
  availableCents: Cents | null;
  closing: {
    /** statements = PDF statements imported here; typed = the day a person gave. */
    basis: "statements" | "typed";
    day: number;
    last: ISODate | null;
    next: ISODate;
    statements: number;
  } | null;
  typed: { limitCents: Cents | null; closingDay: number | null };
  editable: boolean;
  balanceUpdatedAt: string | null;
}

export interface CardsPageData {
  cards: CardView[];
  totals: CardTotals;
  cash: CashBuffer & {
    cashCents: Cents;
    cashAccounts: number;
    owedCents: Cents;
    spendCents: Cents;
    /** Days the spending average covers (fewer when the history is shorter). */
    spanDays: number;
  };
  /** Cards and cash in another currency than the household's are left out of the totals. */
  currency: string;
  leftOut: number;
}

const nameOf = (a: AccessibleAccount) => a.customName || a.name;
const shown = (a: AccessibleAccount) => !a.isArchived && !a.isHidden;

/** PDF statement closing dates per card (a merged card's feeds included), newest first. */
async function closingsOf(cardIds: string[]): Promise<Map<string, ISODate[]>> {
  const out = new Map<string, ISODate[]>();
  if (!cardIds.length) return out;
  const ids = sql.join(
    cardIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await db.execute<{ card: string; closing: string }>(sql`
    select coalesce(a.merged_into_id, a.id)::text as card, coalesce(b.details->>'closing', b.details->>'to') as closing
    from import_batches b join accounts a on a.id = b.account_id
    where (a.id in (${ids}) or a.merged_into_id in (${ids}))
      and b.undone_at is null and lower(coalesce(b.file_name, '')) like '%.pdf'
      and coalesce(b.details->>'closing', b.details->>'to') ~ '^\\d{4}-\\d{2}-\\d{2}$'
    order by 2 desc
  `);
  for (const r of rows) {
    const list = out.get(r.card) ?? [];
    if (list.length < CLOSINGS && !list.includes(r.closing)) list.push(r.closing);
    out.set(r.card, list);
  }
  return out;
}

/** When one card's statements close: the dates its imported PDF statements closed (newest first), and its usual day. */
export async function cardClosings(account: { id: string; metadata: unknown }): Promise<{ closings: ISODate[]; closingDay: number | null }> {
  const closings = (await closingsOf([account.id])).get(account.id) ?? [];
  return { closings, closingDay: usualClosingDay(closings) ?? cardDetailsOf(account.metadata)?.closingDay ?? null };
}

/** Usual spending over the last `BUFFER_DAYS` days (yesterday back), as Reports counts spending. */
async function recentSpending(auth: AuthContext, accounts: AccessibleAccount[], today: ISODate): Promise<{ spendCents: Cents; spanDays: number }> {
  if (!accounts.length) return { spendCents: 0, spanDays: 0 };
  const to = addDays(today, -1);
  const from = addDays(today, -BUFFER_DAYS);
  const ids = accounts.map((a) => a.id);
  const [index, lines, first] = await Promise.all([
    getCategoryIndex(auth),
    db.execute<{ category_id: string | null; amount_cents: string }>(sql`
      select i.category_id, i.amount_cents::text as amount_cents from ${lineItemsSql(ids, from, to)} i
    `),
    db.execute<{ d: string | null }>(sql`
      select min(t.date)::text as d from transactions t
      where t.account_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) and not t.is_transfer and not t.is_excluded
    `),
  ]);
  const kind = (id: string | null) => (id ? (index.get(id)?.groupKind ?? null) : null);
  const spendCents = sumCents(lines.map((l) => viewAmount("spending", kind(l.category_id), itemFlow(toCents(l.amount_cents))) ?? 0));
  const since = first[0]?.d;
  const spanDays = since ? Math.max(0, Math.min(BUFFER_DAYS, diffDays(today, since))) : 0;
  return { spendCents: Math.max(0, spendCents), spanDays };
}

export async function getCardsPageData(auth: AuthContext, scope: Scope, today: ISODate, currency: string): Promise<CardsPageData> {
  const accounts = (await listAccessibleAccounts(auth, scope)).filter(shown);
  const cardAccounts = accounts.filter((a) => a.accountClass === "credit_card");
  const closings = await closingsOf(cardAccounts.map((a) => a.id));

  const cards: CardView[] = cardAccounts.map((a) => {
    const typed = cardDetailsOf(a.metadata);
    const owedCents = owedOn(a.currentBalanceCents);
    const limitCents = a.creditLimitCents && a.creditLimitCents > 0 ? a.creditLimitCents : (typed?.limitCents ?? null);
    const limitSource = a.creditLimitCents && a.creditLimitCents > 0 ? "bank" : typed?.limitCents ? "typed" : null;
    const list = closings.get(a.id) ?? [];
    const statementDay = usualClosingDay(list);
    const day = statementDay ?? typed?.closingDay ?? null;
    return {
      id: a.id,
      name: nameOf(a),
      institution: a.institutionName,
      mask: a.mask,
      currency: a.currency,
      visibility: a.visibility,
      balanceCents: a.currentBalanceCents,
      owedCents,
      limitCents,
      limitSource,
      useBps: cardUseBps(owedCents, limitCents),
      availableCents: limitCents ? limitCents - owedCents : null,
      closing: day
        ? { basis: statementDay ? "statements" : "typed", day, last: list[0] ?? null, next: nextClosing(day, today), statements: list.length }
        : null,
      typed: { limitCents: typed?.limitCents ?? null, closingDay: typed?.closingDay ?? null },
      editable: a.accessLevel !== "viewer",
      balanceUpdatedAt: a.balanceUpdatedAt?.toISOString() ?? null,
    };
  });

  const sameCurrency = (c: { currency: string }) => c.currency === currency;
  const cashAccounts = accounts.filter((a) => CASH_CLASSES.has(a.accountClass) && sameCurrency(a));
  const cashCents = sumCents(cashAccounts.map((a) => a.currentBalanceCents));
  const counted = cards.filter(sameCurrency);
  const totals = cardTotals(counted);
  const { spendCents, spanDays } = await recentSpending(auth, cashFlowAccounts(accounts.filter(sameCurrency)), today);
  return {
    cards,
    totals,
    cash: { ...cashBuffer({ cashCents, owedCents: totals.owedCents, spendCents, spanDays }), cashCents, cashAccounts: cashAccounts.length, owedCents: totals.owedCents, spendCents, spanDays },
    currency,
    leftOut: cards.length - counted.length + accounts.filter((a) => CASH_CLASSES.has(a.accountClass) && !sameCurrency(a)).length,
  };
}
