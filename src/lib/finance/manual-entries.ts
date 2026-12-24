import type { ISODate } from "@/lib/dates";
import type { AccountClass } from "@/lib/db/schema";
import { DERIVABLE_CLASSES, DERIVED_SOURCE } from "./balance-history";

/**
 * Transactions entered by hand (cron-safe, pure). They live in any account the person can edit and
 * carry `external_id = manual:<uuid>`, so no sync or import ever touches them and Data coverage
 * counts them as "entered by hand".
 *
 * Balance: a synced account's balance is the bank's, so an entry there is a correction that only
 * shapes the balance history. A manual cash or card account has no bank: its balance is what was
 * last recorded by hand, so an entry moves it, from the entry's day up to the next recorded balance
 * (a count, an import, a statement), which already counts it. Other manual accounts are valued by
 * holdings, estimates or a count, and keep their balance.
 */

export const MANUAL_ID_PREFIX = "manual:";

export const isManualEntry = (externalId: string) => externalId.startsWith(MANUAL_ID_PREFIX);

interface EntryFacts {
  accountId: string;
  date: ISODate;
  amountCents: number;
  payee: string;
  notes: string | null;
  categoryId: string | null;
}

/**
 * Whether `sent` is the entry already `saved` under the same form's id: the first try was saved but its answer never
 * reached the person, who pressed Add again. No category sent = the rules chose, whatever they chose.
 */
export function isSameEntry(saved: EntryFacts, sent: EntryFacts): boolean {
  return (
    saved.accountId === sent.accountId &&
    saved.date === sent.date &&
    saved.amountCents === sent.amountCents &&
    saved.payee === sent.payee &&
    saved.notes === sent.notes &&
    (sent.categoryId === null || saved.categoryId === sent.categoryId)
  );
}

export function entryMovesBalance(account: { provider: string; accountClass: AccountClass }): boolean {
  return account.provider === "manual" && DERIVABLE_CLASSES.has(account.accountClass);
}

/** Balances that only carry the current one forward: the nightly job, a sync, demo history. */
export const COPY_SOURCES: ReadonlySet<string> = new Set(["cron", "sync", "seed"]);
/** A balance recorded by hand ("Update balance", or the one a manual account was created with). */
export const HAND_SOURCE = "manual";

export interface SnapshotRef {
  date: ISODate;
  source: string;
}

export interface BalanceShift {
  /** Snapshot days whose balance moves with the entry. */
  dates: ISODate[];
  /** Whether the account's current balance moves too. */
  current: boolean;
  /** The first balance recorded after the entry, which already counts it. */
  countedOn: ISODate | null;
}

/**
 * Where a new entry dated `date` moves a manual account's balance. Copies from that day up to the next
 * recorded balance move with it; the current balance moves when nothing was recorded after it.
 *
 * A balance recorded on a later day already counts the entry. On the entry's own day, one recorded by
 * hand so far moves with it (an account opened today, then today's lunch); an imported or statement
 * balance is exact and stays. Derived days are ignored: they are rebuilt afterwards. What an entry
 * did when it is changed or deleted later depends on what came since: `balance-replay.ts`.
 */
export function planBalanceShift(snapshots: SnapshotRef[], date: ISODate): BalanceShift {
  const recorded = (s: SnapshotRef) => s.source !== DERIVED_SOURCE && !COPY_SOURCES.has(s.source);
  const counts = (s: SnapshotRef) => recorded(s) && s.date > date;
  const countedOn =
    snapshots
      .filter(counts)
      .map((s) => s.date)
      .sort()[0] ?? null;
  const dates = snapshots
    .filter(
      (s) =>
        s.date >= date &&
        (countedOn === null || s.date < countedOn) &&
        (COPY_SOURCES.has(s.source) || (s.source === HAND_SOURCE && s.date === date)),
    )
    .map((s) => s.date)
    .sort();
  return { dates, current: countedOn === null, countedOn };
}
