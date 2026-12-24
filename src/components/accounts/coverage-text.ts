import type { AccountClass } from "@/lib/db/schema";
import { addDays, dayLabel, formatMonthLabel, monthEnd, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import type { ConnectionHealthView } from "@/lib/data/coverage";
import type { CoverageCell, CoverageIssue, Freshness, TxOrigin } from "@/lib/finance/coverage";
import { formatCents } from "@/lib/money";

/**
 * Words for the data-coverage page (plain module: the page renders the issue list on the server and
 * the grid's detail line in the browser from the same text).
 */

export const ORIGIN_LABELS: Record<TxOrigin, string> = {
  synced: "Synced",
  statement: "PDF statement",
  csv: "CSV import",
  manual: "Entered by hand",
  email: "Alert email",
};

/** "12 synced, 3 from PDF statements". */
const ORIGIN_PHRASE: Record<TxOrigin, string> = {
  synced: "synced",
  statement: "from PDF statements",
  csv: "from CSV files",
  manual: "entered by hand",
  email: "from alert emails",
};

/** Fill per cell kind: categorical hues in fixed order for the origins, neutral for the rest. */
export const ORIGIN_FILL: Record<TxOrigin | "balances", string> = {
  synced: "var(--cat-1)",
  statement: "var(--cat-2)",
  csv: "var(--cat-3)",
  manual: "var(--cat-4)",
  email: "var(--cat-5)",
  balances: "var(--cat-other)",
};

const SOURCE_WORD: Record<string, string> = { statement: "statement", import: "imported" };

export function monthSpanLabel(from: ISOMonth, to: ISOMonth): string {
  if (from === to) return formatMonthLabel(from);
  if (from.slice(0, 4) === to.slice(0, 4)) return `${formatMonthLabel(from).split(" ")[0]} – ${formatMonthLabel(to)}`;
  return `${formatMonthLabel(from)} – ${formatMonthLabel(to)}`;
}

/** "Feb 28 and Mar 31, 2026" or "Jun 1 to Oct 24, 2026": the year once when both share it. */
function dayPair(from: ISODate, to: ISODate, joiner: string): string {
  const head = from.slice(0, 4) === to.slice(0, 4) ? dayLabel(from) : dayLabel(from, true);
  return `${head} ${joiner} ${dayLabel(to, true)}`;
}

function listMonths(months: ISOMonth[]): string {
  const names = months.map((m) => formatMonthLabel(m));
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export interface IssueText {
  kind: CoverageIssue["kind"];
  title: string;
  detail: string;
  /** The month to open in Transactions. */
  month: ISOMonth;
}

export function describeIssue(issue: CoverageIssue, currency: string): IssueText {
  const money = (c: number, sign = false) => formatCents(c, { currency, signDisplay: sign ? "always" : "auto" });
  if (issue.kind === "break") {
    const { from, to, movedCents, differenceCents } = issue.check;
    const missing = issue.quietMonths.length
      ? ` Nothing was imported for ${listMonths(issue.quietMonths)}: ${issue.quietMonths.length === 1 ? "that statement is" : "those statements are"} probably missing.`
      : " Some transactions are probably missing or counted twice, or one of the balances is wrong.";
    return {
      kind: "break",
      title: `Balances don't add up between ${dayPair(from.date, to.date, "and")}`,
      detail:
        `The ${SOURCE_WORD[from.source] ?? "recorded"} balance went from ${money(from.cents)} to ${money(to.cents)} ` +
        `(${money(to.cents - from.cents, true)}), but the transactions in between add up to ${money(movedCents, true)}: ` +
        `${money(Math.abs(differenceCents))} is unexplained.${missing}`,
      month: (issue.quietMonths[0] ?? addDays(from.date, 1)).slice(0, 7),
    };
  }
  if (issue.kind === "gap") {
    const span = monthSpanLabel(issue.fromMonth, issue.toMonth);
    return {
      kind: "gap",
      title: `No transactions in ${span}`,
      detail: `There are transactions before and after. Unless the account was really that quiet, ${issue.fromMonth === issue.toMonth ? "that month's statement is" : "those statements are"} missing.`,
      month: issue.fromMonth,
    };
  }
  return {
    kind: "negative",
    title:
      issue.from === issue.to
        ? `Balance below zero on ${dayLabel(issue.from, true)}`
        : `Balance below zero from ${dayPair(issue.from, issue.to, "to")}`,
    detail:
      `Daily balances are worked out backwards from the next known balance, and they reach ${money(issue.lowestCents)} ` +
      `on ${dayLabel(issue.lowestDate, true)}. A deposit before then is probably missing, or a recorded balance is wrong.`,
    month: issue.lowestDate.slice(0, 7),
  };
}

/** Whether an issue touches a month. */
export function issueInMonth(issue: CoverageIssue, month: ISOMonth): boolean {
  const [a, b] =
    issue.kind === "break"
      ? [addDays(issue.check.from.date, 1), issue.check.to.date]
      : issue.kind === "gap"
        ? [monthStart(issue.fromMonth), monthEnd(issue.toMonth)]
        : [issue.from, issue.to];
  return a <= monthEnd(month) && b >= monthStart(month);
}

export function describeCell(cell: CoverageCell): string[] {
  const total = (Object.keys(ORIGIN_LABELS) as TxOrigin[]).reduce((n, o) => n + cell.counts[o], 0);
  const lines: string[] = [];
  if (total) {
    const parts = (Object.keys(ORIGIN_LABELS) as TxOrigin[])
      .filter((o) => cell.counts[o] > 0)
      .map((o) => `${cell.counts[o]} ${ORIGIN_PHRASE[o]}`);
    lines.push(`${total} transaction${total === 1 ? "" : "s"}: ${parts.join(", ")}.`);
  } else if (cell.kind === "before") {
    lines.push("Before this account's history starts.");
  } else {
    lines.push(cell.hasBalances ? "No transactions; balances were recorded." : "No transactions.");
  }
  if (cell.checkableDays > 0 && cell.verifiedDays >= cell.checkableDays) {
    lines.push("Every day adds up against statement or imported balances.");
  } else if (cell.verifiedDays > 0) {
    lines.push(`${cell.verifiedDays} of ${cell.checkableDays} days add up against statement or imported balances.`);
  }
  return lines;
}

export interface FreshnessText {
  text: string;
  stale: boolean;
  /** For the issue list when stale (imported accounts; a broken feed is listed by connection). */
  title?: string;
  detail?: string;
  href?: string;
  action?: string;
}

export function describeFreshness(f: Freshness, accountClass: AccountClass, relative: (iso: string) => string): FreshnessText {
  if (f.kind === "feed") {
    const ago = f.lastSuccessAt ? relative(f.lastSuccessAt) : null;
    switch (f.health) {
      case "reauth":
        return { text: "Needs reconnecting", stale: true };
      case "stale":
        return { text: ago ? `Last synced ${ago}` : "Never synced", stale: true };
      case "paused":
        return { text: ago ? `Sync paused · synced ${ago}` : "Sync paused", stale: false };
      case "failing":
        return { text: `Synced ${ago} · last try failed`, stale: false };
      default:
        return { text: `Synced ${ago}`, stale: false };
    }
  }
  if (f.kind === "imported") {
    if (!f.dataThrough) return { text: "Nothing imported", stale: true, title: "Nothing imported yet", detail: "Import a statement or CSV file to fill in its history.", href: "/import", action: "Import" };
    const text = `Data through ${dayLabel(f.dataThrough, true)}`;
    return f.stale
      ? { text, stale: true, title: `Newest data is from ${dayLabel(f.dataThrough, true)}`, detail: "A newer statement is probably out: import it to keep balances and reports current.", href: "/import", action: "Import" }
      : { text, stale: false };
  }
  if (accountClass === "investment" || accountClass === "retirement") return { text: "Valued from its holdings", stale: false };
  if (accountClass === "real_estate") return { text: "Estimated or kept by hand", stale: false };
  return { text: "Balance kept by hand", stale: false };
}

/** A connection that needs the person: one line in the issue list, whatever number of accounts it feeds. */
export function describeConnection(c: ConnectionHealthView, relative: (iso: string) => string): { title: string; detail: string } | null {
  const feeds = `It feeds ${c.accounts} of the accounts here`;
  const who = (mine: string, theirs: string) => (c.mine ? mine : `${c.ownerName || "Whoever linked it"} ${theirs}`);
  if (c.health === "reauth")
    return {
      title: `${c.name} needs reconnecting`,
      detail: `${feeds}. Nothing new arrives until ${who("you reconnect it", "reconnects it")} on the Accounts page. It's also tried once a day, in case the bank lets it in again.`,
    };
  if (c.health === "stale")
    return {
      title: c.lastSuccessAt ? `${c.name} last synced ${relative(c.lastSuccessAt)}` : `${c.name} has never synced`,
      detail: `${feeds}. Scheduled syncs aren't getting through: ${who("try Sync now", "can try Sync now")} on the Accounts page.`,
    };
  return null;
}
