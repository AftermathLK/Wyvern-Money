/**
 * A transaction's change history (`transaction_changes`): what each recorded change says, in words. Plain module
 * (browser + server); the rows come from the database trigger and the split code.
 */

/** What changed a transaction. `person` = a member by hand; the rest are the app's own steps. */
export const ACTOR_KINDS = ["person", "sync", "import", "email", "merge", "rule", "ai", "auto", "system"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export const CHANGE_FIELDS = [
  "payee",
  "category",
  "amount",
  "date",
  "account",
  "status",
  "split",
  "parts",
  "transfer",
  "excluded",
  "notes",
  "tags",
  "lock",
  "removed",
] as const;
export type ChangeField = (typeof CHANGE_FIELDS)[number];

/** One split part as the history keeps it. */
export interface PartValue {
  categoryId: string | null;
  cents: number;
}

export interface ChangeEntry {
  /** ISO timestamp; changes made in one step share it. */
  at: string;
  actor: ActorKind;
  /** The person who did it (or started the step), when there is one and the viewer may know. */
  userName: string | null;
  field: ChangeField;
  oldValue: unknown;
  newValue: unknown;
  /** A bank feed reported this for a row in a locked statement; it wasn't applied. */
  held: boolean;
}

/** Names the viewer may see, worked out by the server. */
export interface HistoryLabels {
  category: (id: string) => string;
  account: (id: string) => string;
  money: (cents: number) => string;
  day: (iso: string) => string;
}

const ACTOR_TEXT: Record<ActorKind, string> = {
  person: "",
  sync: "Bank feed",
  import: "File import",
  email: "Alert email",
  merge: "Account merge",
  rule: "Rule",
  ai: "AI suggestion",
  auto: "Automatic matching",
  system: "Wyvern Money",
};

/** Who or what made a change: "Alex", "File import by Alex", "Bank feed". */
export function actorLabel(actor: ActorKind, userName: string | null): string {
  if (actor === "person") return userName ?? "A former member";
  return userName ? `${ACTOR_TEXT[actor]} by ${userName}` : ACTOR_TEXT[actor];
}

const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
const bool = (v: unknown) => v === true;

function partsOf(v: unknown): PartValue[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((p) => {
    const cents = num((p as { cents?: unknown })?.cents);
    const id = (p as { categoryId?: unknown })?.categoryId;
    return cents === null ? [] : [{ categoryId: typeof id === "string" ? id : null, cents }];
  });
}

const STATUS_TEXT: Record<string, string> = { pending: "pending", posted: "posted", reconciled: "confirmed by a statement" };

/**
 * One change in words: what it was about and how it went. `from`/`to` are null when a sentence says it all
 * ("Marked as a transfer").
 */
export function changeLine(e: Pick<ChangeEntry, "field" | "oldValue" | "newValue" | "held">, labels: HistoryLabels): {
  what: string;
  from: string | null;
  to: string | null;
} {
  const o = e.oldValue;
  const n = e.newValue;
  const text = (v: unknown, empty = "none") => (str(v)?.trim() ? str(v)! : empty);
  const cat = (v: unknown) => (str(v) ? labels.category(str(v)!) : "none");
  switch (e.field) {
    case "payee":
      return { what: "Payee", from: text(o, "blank"), to: text(n, "blank") };
    case "category":
      return { what: "Category", from: cat(o), to: cat(n) };
    case "amount": {
      const a = num(o);
      const b = num(n);
      return { what: e.held ? "Bank reported another amount" : "Amount", from: a === null ? null : labels.money(a), to: b === null ? null : labels.money(b) };
    }
    case "date":
      return { what: e.held ? "Bank reported another date" : "Date", from: str(o) ? labels.day(str(o)!) : null, to: str(n) ? labels.day(str(n)!) : null };
    case "account":
      return { what: "Moved", from: str(o) ? labels.account(str(o)!) : null, to: str(n) ? labels.account(str(n)!) : null };
    case "status":
      return { what: "Status", from: STATUS_TEXT[str(o) ?? ""] ?? null, to: STATUS_TEXT[str(n) ?? ""] ?? null };
    case "split":
      return { what: bool(n) ? "Split into parts" : "Split removed", from: null, to: null };
    case "parts": {
      const list = partsOf(n);
      return {
        what: list.length ? "Split parts" : "Split removed",
        from: null,
        to: list.length ? list.map((p) => `${cat(p.categoryId)} ${labels.money(p.cents)}`).join(" + ") : null,
      };
    }
    case "transfer":
      return { what: bool(n) ? "Marked as a transfer" : "No longer a transfer", from: null, to: null };
    case "excluded":
      return { what: bool(n) ? "Left out of totals" : "Counted in totals again", from: null, to: null };
    case "notes":
      return { what: str(n)?.trim() ? "Notes" : "Notes cleared", from: null, to: str(n)?.trim() ? str(n) : null };
    case "tags": {
      const before = new Set(Array.isArray(o) ? o.filter((t): t is string => typeof t === "string") : []);
      const after = new Set(Array.isArray(n) ? n.filter((t): t is string => typeof t === "string") : []);
      const added = [...after].filter((t) => !before.has(t));
      const removed = [...before].filter((t) => !after.has(t));
      const parts = [added.length ? `added ${added.join(", ")}` : "", removed.length ? `removed ${removed.join(", ")}` : ""].filter(Boolean);
      return { what: "Tags", from: null, to: parts.join("; ") || null };
    }
    case "lock":
      return str(n)
        ? { what: `Locked in the statement closing ${labels.day(str(n)!)}`, from: null, to: null }
        : { what: str(o) ? `Unlocked from the statement closing ${labels.day(str(o)!)}` : "Unlocked", from: null, to: null };
    case "removed":
      return { what: "Bank feed removed it; kept, as its statement is locked", from: null, to: null };
  }
}

export interface ChangeGroup {
  at: string;
  who: string;
  held: boolean;
  lines: { what: string; from: string | null; to: string | null }[];
}

/**
 * Entries newest first, grouped by step (same time, actor and person). Within a step that splits a row, its
 * category going to "none" isn't repeated (the split says it), nor is a split flag beside the parts it lists.
 */
export function groupChanges(entries: ChangeEntry[], labels: HistoryLabels): ChangeGroup[] {
  const sorted = [...entries].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const groups: { key: string; entries: ChangeEntry[] }[] = [];
  for (const e of sorted) {
    const key = `${e.at}|${e.actor}|${e.userName ?? ""}|${e.held}`;
    const last = groups.at(-1);
    if (last?.key === key) last.entries.push(e);
    else groups.push({ key, entries: [e] });
  }
  return groups.map(({ entries: list }) => {
    const splitting = list.some((e) => (e.field === "split" && e.newValue === true) || (e.field === "parts" && partsOf(e.newValue).length));
    const hasParts = list.some((e) => e.field === "parts");
    const shown = list.filter(
      (e) => !(splitting && e.field === "category" && e.newValue === null) && !(hasParts && e.field === "split"),
    );
    const order = (f: ChangeField) => CHANGE_FIELDS.indexOf(f);
    shown.sort((a, b) => order(a.field) - order(b.field));
    return {
      at: list[0].at,
      who: actorLabel(list[0].actor, list[0].userName),
      held: list[0].held,
      lines: shown.map((e) => changeLine(e, labels)),
    };
  });
}

/** A split's parts as the history keeps them (category and cents, in order). */
export function partValues(parts: { categoryId: string | null; amountCents: number }[]): PartValue[] {
  return parts.map((p) => ({ categoryId: p.categoryId, cents: p.amountCents }));
}

/** Whether two part lists differ (order counts: it's how they're shown). */
export function partsDiffer(a: PartValue[], b: PartValue[]): boolean {
  return a.length !== b.length || a.some((p, i) => p.categoryId !== b[i].categoryId || p.cents !== b[i].cents);
}
