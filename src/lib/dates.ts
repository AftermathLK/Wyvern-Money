/**
 * Date-only helpers. Calendar dates travel as ISO strings ("YYYY-MM-DD"); arithmetic is done in UTC
 * so DST never shifts a day. "Today" is computed in the household's timezone.
 */

export type ISODate = string; // YYYY-MM-DD
export type ISOMonth = string; // YYYY-MM

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A real calendar day: "2026-02-30" is refused (Date.parse would roll it over to March 2). */
export function isISODate(v: string): boolean {
  if (!ISO_DATE_RE.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function isISOMonth(v: string | null | undefined): v is ISOMonth {
  return !!v && ISO_MONTH_RE.test(v);
}

/**
 * Today in `timeZone` (the household's). Without one: the server's TZ, else the device's own zone (a browser has no
 * TZ variable, and UTC would read tomorrow's date there every evening in the Americas), else UTC.
 */
export function todayISO(timeZone = process.env.TZ?.trim() || deviceTimeZone() || "UTC"): ISODate {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
      new Date(),
    );
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export function currentMonth(timeZone?: string): ISOMonth {
  return todayISO(timeZone).slice(0, 7);
}

function toUTC(d: ISODate): Date {
  return new Date(`${d}T00:00:00Z`);
}

function fromUTC(d: Date): ISODate {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: ISODate, days: number): ISODate {
  const dt = toUTC(d);
  dt.setUTCDate(dt.getUTCDate() + days);
  return fromUTC(dt);
}

export function addMonths(month: ISOMonth, delta: number): ISOMonth {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

export function monthStart(month: ISOMonth): ISODate {
  return `${month}-01`;
}

export function monthEnd(month: ISOMonth): ISODate {
  return addDays(monthStart(addMonths(month, 1)), -1);
}

export function daysInMonth(month: ISOMonth): number {
  return Number(monthEnd(month).slice(8, 10));
}

export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((toUTC(a).getTime() - toUTC(b).getTime()) / 86_400_000);
}

/** Unix seconds at UTC midnight of a date. */
export function toEpochSeconds(d: ISODate): number {
  return Math.floor(toUTC(d).getTime() / 1000);
}

export function epochSecondsToISO(seconds: number, timeZone?: string): ISODate {
  if (!Number.isFinite(seconds)) throw new RangeError("Not a timestamp.");
  const date = new Date(seconds * 1000);
  if (!timeZone) return fromUTC(date);
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    // A time zone this runtime doesn't know: the UTC day rather than a failed sync or page.
    return fromUTC(date);
  }
}

/** The calendar day a moment falls on in `timeZone` (the household's); without one, the UTC day. */
export function isoDateOf(moment: Date, timeZone?: string): ISODate {
  return epochSecondsToISO(moment.getTime() / 1000, timeZone);
}

export function formatDateShort(d: ISODate): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(toUTC(d));
}

export function formatDateLong(d: ISODate): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
    toUTC(d),
  );
}

export function formatMonthLabel(month: ISOMonth, style: "long" | "short" = "long"): string {
  return new Intl.DateTimeFormat("en-US", { month: style, year: "numeric", timeZone: "UTC" }).format(
    toUTC(monthStart(month)),
  );
}

/** "Dec 4, 2026, 3:12 PM" in the viewer's time zone (an instant, not a calendar date). */
export function formatDateTime(date: Date | string): string {
  const t = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(t);
}

/** Milliseconds since `date` (negative if it lies in the future). */
export function ageMs(date: Date | string): number {
  return Date.now() - (typeof date === "string" ? new Date(date) : date).getTime();
}

export function formatRelativeTime(date: Date | string | null | undefined): string {
  if (!date) return "never";
  const t = typeof date === "string" ? new Date(date) : date;
  const diff = Date.now() - t.getTime();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 86_400_000],
    ["month", 30 * 86_400_000],
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
  ];
  for (const [unit, ms] of units) {
    if (abs >= ms) return rtf.format(-Math.round(diff / ms), unit);
  }
  return "just now";
}

/** For a scheduled time (a job's next run): "in under a minute" rather than formatRelativeTime's "just now". */
export function formatTimeUntil(date: Date | string | null | undefined): string {
  if (!date) return "never";
  const t = typeof date === "string" ? new Date(date) : date;
  return t.getTime() - Date.now() < 60_000 ? "in under a minute" : formatRelativeTime(t);
}

// Short chart/list labels (pure, client- and server-safe)

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" -> "Mar", or "Mar ’26" with the year. */
export function monthTick(month: string, withYear = false): string {
  const [y, m] = month.split("-");
  const label = SHORT_MONTHS[Number(m) - 1] ?? month;
  return withYear ? `${label} ’${y.slice(2)}` : label;
}

/** "2026-03-14" -> "Mar 14" (or "Mar 14, 2026"). */
export function dayLabel(date: string, withYear = false): string {
  const [y, m, d] = date.split("-");
  return `${SHORT_MONTHS[Number(m) - 1]} ${Number(d)}${withYear ? `, ${y}` : ""}`;
}
