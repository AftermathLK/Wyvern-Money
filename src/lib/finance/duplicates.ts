import type { AccountClass } from "@/lib/db/schema";

/**
 * Accounts that look like copies of one real account (plain module: browser + server + tests).
 * `merge.ts` does the merging.
 */

export const LIABILITY_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>(["credit_card", "loan", "other_liability"]);
export const accountSide = (c: AccountClass) => (LIABILITY_CLASSES.has(c) ? "liability" : "asset");

/** Two balance reports this close together describe the same moment. */
const SAME_TIME_MS = 86_400_000;

export interface BalanceReport {
  currentBalanceCents: number;
  /** When the bank reported it; a feed that stopped updating keeps its old time. */
  balanceUpdatedAt: Date | string | null;
}

/** Different balances reported within a day of each other. A stale copy differing from a fresh one is normal. */
function disagree(a: BalanceReport, b: BalanceReport): boolean {
  if (!a.balanceUpdatedAt || !b.balanceUpdatedAt || a.currentBalanceCents === b.currentBalanceCents) return false;
  return Math.abs(new Date(a.balanceUpdatedAt).getTime() - new Date(b.balanceUpdatedAt).getTime()) <= SAME_TIME_MS;
}

/**
 * Copies of one real account agree on its balance. Two that each reported within a day of the other
 * but show different balances are more likely different accounts sharing a name (a bank can label
 * several cards alike).
 */
export function balancesDisagree(list: BalanceReport[]): boolean {
  return list.some((a, i) => list.slice(i + 1).some((b) => disagree(a, b)));
}

export interface DuplicateCandidate extends BalanceReport {
  id: string;
  connectionId: string;
  name: string;
  mask: string | null;
  institutionName: string | null;
  accountClass: AccountClass;
  currency: string;
  /** Ids the owner said are not the same account. */
  notDuplicateOf: string[];
}

/** Last 3-4 digits from the mask, else from the end of the name ("Store Card (1234)"). */
export function accountLast4(mask: string | null, name: string): string | null {
  return mask?.match(/(\d{3,4})\s*$/)?.[1] ?? name.match(/\(?(\d{3,4})\)?\s*$/)?.[1] ?? null;
}

const normalizeName = (s: string) =>
  s
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Two accounts one connection lists under different institutions, with different balances reported
 * at the same time, are different accounts. Balances from different dates prove nothing: some card
 * banks show every card a person has with them under each of their store logins, and links
 * that stopped updating on different days then list one card at several old balances.
 */
function knownDistinct(x: DuplicateCandidate, y: DuplicateCandidate): boolean {
  if (x.connectionId !== y.connectionId) return false;
  const a = normalizeName(x.institutionName ?? "");
  const b = normalizeName(y.institutionName ?? "");
  return !!a && !!b && a !== b && disagree(x, y);
}

/**
 * Groups of accounts that look like the same real account: same side (asset / liability), currency
 * and last digits; without digits, same name at the same institution. Pairs the owner dismissed and
 * pairs known to be distinct do not link two accounts; each group is a connected set of the rest.
 */
export function findDuplicateGroups(list: DuplicateCandidate[]): string[][] {
  const byKey = new Map<string, DuplicateCandidate[]>();
  for (const a of list) {
    const digits = accountLast4(a.mask, a.name);
    const base = `${accountSide(a.accountClass)}|${a.currency}`;
    const key = digits
      ? `${base}|#${digits}`
      : `${base}|n:${normalizeName(a.name)}|${normalizeName(a.institutionName ?? "")}`;
    if (!digits && !normalizeName(a.name)) continue;
    const g = byKey.get(key) ?? [];
    g.push(a);
    byKey.set(key, g);
  }
  const dismissed = (x: DuplicateCandidate, y: DuplicateCandidate) => x.notDuplicateOf.includes(y.id) || y.notDuplicateOf.includes(x.id);
  const out: string[][] = [];
  for (const g of byKey.values()) {
    if (g.length < 2) continue;
    // Union-find over the pairs that may be the same account.
    const parent = g.map((_, i) => i);
    const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    for (let i = 0; i < g.length; i++) {
      for (let j = i + 1; j < g.length; j++) {
        if (!dismissed(g[i], g[j]) && !knownDistinct(g[i], g[j])) parent[root(j)] = root(i);
      }
    }
    const sets = new Map<number, string[]>();
    g.forEach((a, i) => sets.set(root(i), [...(sets.get(root(i)) ?? []), a.id]));
    for (const ids of sets.values()) if (ids.length > 1) out.push(ids);
  }
  return out;
}
