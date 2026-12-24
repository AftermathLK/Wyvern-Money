/**
 * Every two weeks, or twice a month? (pure, no I/O). The dates of both are about two weeks apart, and for a few months in a
 * row they can be exactly 14 days apart either way, so the gaps alone say nothing: what tells them apart is how far the
 * dates stray from each schedule once weekends and holidays are allowed for.
 */
import { addDays, addMonths, daysInMonth, diffDays, type ISODate } from "@/lib/dates";
import { businessDay, businessDayAfter } from "./business-days";

/**
 * The two days a twice-a-month schedule falls on, from its anchor's day of the month: the 1st and the 15th, else a day and the
 * one 15 days later (the 5th and the 20th, the 15th and the 30th, the 16th and the 31st), cut to the month's length.
 */
export function twiceAMonth(day: number): [number, number] {
  if (day === 1) return [1, 15];
  const first = day > 15 ? day - 15 : day;
  return [first, first + 15];
}

const ordinal = (n: number) => `${n}${n > 10 && n < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
/** "the 1st and the 15th" for a day of the month. */
export const twiceAMonthText = (day: number): string => twiceAMonth(day).map((d) => `the ${ordinal(d)}`).join(" and ");

export interface Cadence {
  frequency: "biweekly" | "semimonthly";
  /** A day of the schedule: the others are counted from it. */
  anchor: ISODate;
  /** Twice a month, the second time on the last day of the month (an anchor on the 15th alone means the 30th). */
  monthEnd: boolean;
  /** How many of the dates (of 10,000) fell on the schedule, moved off a weekend or a holiday or not, and how many within three days of it. */
  onBps: number;
  nearBps: number;
}

/** Dates looked at: a job changes its paydays now and then. */
const LAST_DATES = 12;
/** One date is never more than half of two weeks off, whatever happened. */
const MOST = 7;
const NEAR = 3;

const EPOCH: ISODate = "2000-01-01";
const numberOf = (d: ISODate) => diffDays(d, EPOCH);

/** Which way days off move a payment: pay comes before them, most bills after. One schedule does one of the two. */
type Moves = "before" | "after";

/** A date as a day number, the days it may stand for (itself, and those a weekend or a holiday moved to it), and its months' first days. */
interface Seen {
  day: number;
  standsFor: Record<Moves, ReadonlySet<number>>;
  months: { first: number; days: number }[];
}
function seenOn(date: ISODate): Seen {
  const day = numberOf(date);
  const standsFor = { before: new Set([day]), after: new Set([day]) };
  // Five days at most: a long weekend and a holiday.
  for (let k = 1; k <= 5; k++) {
    if (businessDay(addDays(date, k)) === date) standsFor.before.add(day + k);
    if (businessDayAfter(addDays(date, -k)) === date) standsFor.after.add(day - k);
  }
  const months = [-1, 0, 1].map((k) => addMonths(date.slice(0, 7), k)).map((m) => ({ first: numberOf(`${m}-01`), days: daysInMonth(m) }));
  return { day, standsFor, months };
}

/** The dates against one schedule: how far off in all, how many exactly on the day, on it once moved, and near it. */
interface Fit {
  off: number;
  exact: number;
  on: number;
  near: number;
}
function fitMoved(dates: readonly Seen[], dueNear: (d: Seen) => number[], moves: Moves): Fit {
  const out: Fit = { off: 0, exact: 0, on: 0, near: 0 };
  for (const d of dates) {
    let off = MOST;
    for (const due of dueNear(d)) {
      if (due === d.day) out.exact++;
      off = Math.min(off, d.standsFor[moves].has(due) ? 0 : Math.abs(d.day - due));
    }
    out.off += off;
    if (off === 0) out.on++;
    if (off <= NEAR) out.near++;
  }
  return out;
}
const better = (a: Fit, b: Fit) => a.off < b.off || (a.off === b.off && a.exact > b.exact);
function fit(dates: readonly Seen[], dueNear: (d: Seen) => number[]): Fit {
  const [before, after] = [fitMoved(dates, dueNear, "before"), fitMoved(dates, dueNear, "after")];
  return better(after, before) ? after : before;
}

/** Where the last date may stand in a two-week schedule: on its day first, then further and further off. */
const PHASES = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6, 7];
/** Pairs people are paid on, tried first: at the same fit they win over any other pair. */
const USUAL_PAIRS: [number, number][] = [
  [1, 15],
  [15, 31],
];
const PAIRS: [number, number][] = [...USUAL_PAIRS, ...Array.from({ length: 16 }, (_, i): [number, number] => [16 - i, 31 - i])];

const onDay = (month: string, day: number): ISODate => `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}`;

/** Dates about two weeks apart, oldest first: the schedule they keep best. */
export function twoWeeksOrTwiceAMonth(all: readonly ISODate[]): Cadence {
  const dates = all.slice(-LAST_DATES).map(seenOn);
  const last = all[all.length - 1];
  const share = (n: number) => Math.round((n * 10_000) / dates.length);

  let grid: { fit: Fit; anchor: ISODate } | null = null;
  for (const shift of PHASES) {
    const anchor = numberOf(last) + shift;
    // Its days on either side of the date.
    const f = fit(dates, (d) => {
      const after = anchor - Math.floor((anchor - d.day) / 14) * 14;
      return [after, after - 14];
    });
    if (!grid || better(f, grid.fit)) grid = { fit: f, anchor: addDays(last, shift) };
  }
  let pair: { fit: Fit; days: [number, number]; usual: boolean } | null = null;
  PAIRS.forEach((days, i) => {
    const f = fit(dates, (d) => d.months.flatMap((m) => days.map((day) => m.first + Math.min(day, m.days) - 1)));
    const usual = i < USUAL_PAIRS.length;
    if (!pair || f.off < pair.fit.off || (pair.usual === usual && better(f, pair.fit))) pair = { fit: f, days, usual };
  });
  const [two, twice] = [grid!, pair as unknown as { fit: Fit; days: [number, number]; usual: boolean }];

  // Both fit alike (February and March, or a run of Fridays): twice a month only when the dates are the very days people are
  // paid on, which every two weeks would hit by chance alone.
  const isTwice = twice.fit.off < two.fit.off || (twice.fit.off === two.fit.off && twice.usual && twice.fit.exact * 10 >= dates.length * 6);
  if (!isTwice) return { frequency: "biweekly", anchor: two.anchor, monthEnd: false, onBps: share(two.fit.on), nearBps: share(two.fit.near) };
  const [first, second] = twice.days;
  // An anchor from which `twiceAMonth` reads the same pair: the 1st stands for the 15th too, so 1 and 16 count from the 16th,
  // and 16 and 31 from the 31st of a month that has one.
  const day = first === 1 ? (second === 15 ? 1 : 16) : first;
  return {
    frequency: "semimonthly",
    anchor: first === 16 ? `${last.slice(0, 4)}-01-31` : onDay(last.slice(0, 7), day),
    monthEnd: first === 15 && second === 31,
    onBps: share(twice.fit.on),
    nearBps: share(twice.fit.near),
  };
}
