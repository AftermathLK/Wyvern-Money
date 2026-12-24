import { addDays, addMonths, monthEnd, monthStart, type ISODate } from "@/lib/dates";
import type { RoutineRun } from "./steps";

/** What a digest covers (plain module): yesterday, last Monday to Sunday, or last month. */
export type DigestPeriod = { key: string; label: string; from: ISODate; to: ISODate };

/** The last day a person's digest had its chance: a day whose digest failed doesn't count. */
export function lastDigestChance(run: RoutineRun | undefined): ISODate | null {
  if (!run) return null;
  if (typeof run === "string") return run;
  return run.left.includes("digest") ? addDays(run.date, -1) : run.date;
}

/**
 * The digest due today. A weekly one belongs to Monday, a monthly one to the 1st; when the server was off then (`lastChance`,
 * the last day this person's routine ran, is before it), it comes on the first day the server is back, once: its key stays that
 * of its own day. Someone who never had a routine waits for the next one.
 */
export function duePeriod(freq: "daily" | "weekly" | "monthly", today: ISODate, lastChance: ISODate | null): DigestPeriod | null {
  if (freq === "daily") {
    const y = addDays(today, -1);
    return { key: `daily:${today}`, label: "Yesterday", from: y, to: y };
  }
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const day = freq === "weekly" ? addDays(today, -((weekday + 6) % 7)) : `${today.slice(0, 7)}-01`;
  if (day !== today && !(lastChance && lastChance < day)) return null;
  if (freq === "weekly") return { key: `weekly:${day}`, label: "Last week", from: addDays(day, -7), to: addDays(day, -1) };
  const prev = addMonths(day.slice(0, 7), -1);
  return {
    key: `monthly:${prev}`,
    label: new Date(`${prev}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" }),
    from: monthStart(prev),
    to: monthEnd(prev),
  };
}
