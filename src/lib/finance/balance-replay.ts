import type { ISODate } from "@/lib/dates";
import type { Cents } from "@/lib/money";
import { COPY_SOURCES, HAND_SOURCE } from "./manual-entries";

/**
 * The balances of a cash or card account kept by hand, worked out again from what decided them (plain, cron-safe): balances typed,
 * entries and alerts that moved them, statements, balance files and the nightly copies, in the order they came. Undo of an import
 * runs it with the import and without it and moves every balance by the difference, so it ends where the account would be had the
 * file never been imported, whatever came before, between or after. The steps mirror what the app does as each thing happens:
 * `planBalanceShift` for an entry, `recordBalance` for a balance a bank stated.
 */

/** `at`: when it came (microseconds). `by`: the import it belongs to. */
export type BalanceEvent = { at: number; by: string | null } & (
  /** What the balances really were then, beyond what the records explain (`Drift`). */
  | ({ kind: "drift" } & Omit<Drift, "at">)
  /** A balance typed, or one a merged feed reported: the current one from then on. */
  | { kind: "count"; date: ISODate; cents: Cents; source: string }
  /** An entry or alert that moved the balance. */
  | { kind: "entry"; id: string; date: ISODate; cents: Cents }
  /** An imported transaction: only a balance stated later counts it. */
  | { kind: "row"; id: string; date: ISODate; cents: Cents }
  /**
   * A balance file's days, or any recorded balance nothing follows. `unless`: days it left alone when it came, because there was a
   * balance ("any") or another import had this very one ("import's"); they are its own where that is gone.
   */
  | { kind: "file"; source: string; points: Point[]; unless?: "any" | "import's" }
  /** A PDF statement's balances or an emailed one: what was copied after them follows. */
  | { kind: "stated"; source: string; points: Point[] }
  | { kind: "copy"; date: ISODate; source: string }
  /**
   * The account's type changed between owned and owed, and every balance turned its sign, the ones on record before it too;
   * transactions kept theirs. So what came before moved the balances, as they are recorded now, the other way.
   */
  | { kind: "turn" }
);
export interface Point {
  date: ISODate;
  cents: Cents;
}
/**
 * Stored minus replayed, for the current balance and the copied days, at one moment: what an account had before anything on record,
 * or changes older versions didn't keep. It belongs to the balance each followed then (`from`) and says nothing of another one.
 */
export interface Drift {
  at: number;
  current?: [cents: Cents, from: number];
  days: Record<ISODate, [cents: Cents, from: number]>;
}

/** `from`: when the typed or stated balance it follows was recorded; 0 = none on record. */
interface Followed {
  cents: Cents;
  from: number;
}
export interface DayBalance extends Followed {
  source: string;
  /** A typed one, as it was typed. */
  typed?: Cents;
  at: number;
  by: string | null;
}
export interface Replayed {
  current: Followed;
  days: Map<ISODate, DayBalance>;
  /** The days each import wrote, and what it found there (null = nothing). */
  wrote: Map<string, Map<ISODate, DayBalance | null>>;
}

/** How a transaction that came `at` moves the balances as they are recorded now. */
export const signAt = (at: number, turns: number[]): 1 | -1 => (turns.filter((t) => t > at).length % 2 ? -1 : 1);

/** Of what came at the same moment (an import's rows and balances), in which order it counts. */
const RANK: Record<BalanceEvent["kind"], number> = { drift: 0, count: 1, entry: 2, row: 3, file: 4, stated: 5, copy: 6, turn: 7 };
const EMAIL = "email";
const byDate = (a: Point, b: Point) => a.date.localeCompare(b.date);

export function replay(events: BalanceEvent[]): Replayed {
  const days = new Map<ISODate, DayBalance>();
  const posted: Point[] = [];
  let current: Followed = { cents: 0, from: 0 };
  const wrote: Replayed["wrote"] = new Map();
  const turns = events.flatMap((e) => (e.kind === "turn" ? [e.at] : []));
  const write = (e: { by: string | null; source: string; at: number }, p: Point, on: DayBalance | undefined) => {
    days.set(p.date, { cents: p.cents, from: e.at, source: e.source, at: e.at, by: e.by });
    if (e.by) wrote.set(e.by, (wrote.get(e.by) ?? new Map<ISODate, DayBalance | null>()).set(p.date, on ?? null));
  };
  const recorded = (d: DayBalance) => !COPY_SOURCES.has(d.source);
  const nextRecorded = (after: ISODate): ISODate | null => {
    let next: ISODate | null = null;
    for (const [date, d] of days) if (date > after && recorded(d) && (next === null || date < next)) next = date;
    return next;
  };

  for (const e of [...events].sort((a, b) => a.at - b.at || RANK[a.kind] - RANK[b.kind])) {
    const sign = signAt(e.at, turns);
    switch (e.kind) {
      case "drift":
        if (e.current && e.current[1] === current.from) current = { ...current, cents: current.cents + e.current[0] };
        for (const [date, [cents, from]] of Object.entries(e.days)) {
          const d = days.get(date);
          if (d && !recorded(d) && d.from === from) days.set(date, { ...d, cents: d.cents + cents });
        }
        break;
      case "count":
        days.set(e.date, { cents: e.cents, from: e.at, source: e.source, at: e.at, by: null, typed: e.cents });
        current = { cents: e.cents, from: e.at };
        break;
      case "entry": {
        // A balance typed on the day itself so far was typed before the entry, so it moves too.
        const until = nextRecorded(e.date);
        for (const [date, d] of days) {
          if (date < e.date || (until !== null && date >= until)) continue;
          if (!recorded(d) || (d.source === HAND_SOURCE && date === e.date)) days.set(date, { ...d, cents: d.cents + sign * e.cents });
        }
        if (until === null) current = { ...current, cents: current.cents + sign * e.cents };
        posted.push(e);
        break;
      }
      case "row":
        posted.push(e);
        break;
      case "file":
        for (const p of e.points) {
          const on = days.get(p.date);
          if (on && (e.unless === "any" || (e.unless && on.by && on.cents === p.cents))) continue;
          write(e, p, on);
        }
        break;
      case "stated":
        for (const p of [...e.points].sort(byDate)) {
          const on = days.get(p.date);
          if (on && recorded(on) && !(on.source === EMAIL && e.source !== EMAIL)) continue;
          write(e, p, on);
          const until = nextRecorded(p.date);
          const later = posted.filter((t) => t.date > p.date).sort(byDate);
          let [sum, i] = [p.cents, 0];
          for (const date of [...days.keys()].filter((d) => d > p.date && (until === null || d < until)).sort()) {
            for (; i < later.length && later[i].date <= date; i++) sum += sign * later[i].cents;
            days.set(date, { ...days.get(date)!, cents: sum, from: e.at });
          }
          if (until === null) current = { cents: later.reduce((s, t) => s + sign * t.cents, p.cents), from: e.at };
        }
        break;
      case "copy":
        if (!days.has(e.date)) days.set(e.date, { ...current, source: e.source, at: e.at, by: null });
        break;
    }
  }
  return { current, days, wrote };
}

/** How far the stored balances are from the replayed ones, on copied days from `from` on; null = not at all. */
export function driftOf(was: Replayed, stored: { current: Cents; days: ReadonlyMap<ISODate, { cents: Cents; source: string }> }, at: number, from: ISODate): Drift | null {
  const days: Drift["days"] = {};
  for (const [date, d] of was.days) {
    const s = stored.days.get(date);
    if (date >= from && s && s.source === d.source && COPY_SOURCES.has(s.source) && s.cents !== d.cents) days[date] = [s.cents - d.cents, d.from];
  }
  const current = stored.current - was.current.cents;
  return current || Object.keys(days).length ? { at, ...(current ? { current: [current, was.current.from] as [Cents, number] } : {}), days } : null;
}
