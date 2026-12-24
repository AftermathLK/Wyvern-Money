/** US bank holidays and business days (pure, no I/O): when pay and payments that fall on a day off really move. */
import { addDays, monthEnd, type ISODate } from "@/lib/dates";

const weekday = (d: ISODate) => new Date(`${d}T00:00:00Z`).getUTCDay();
const iso = (y: number, m: number, d: number): ISODate => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** The nth (1-based) given weekday of a month; n = -1 is the last one. */
function nthWeekday(year: number, month: number, dow: number, n: number): ISODate {
  const first = iso(year, month, 1);
  if (n > 0) return addDays(first, ((dow - weekday(first) + 7) % 7) + (n - 1) * 7);
  const last = monthEnd(first.slice(0, 7));
  return addDays(last, -((weekday(last) - dow + 7) % 7));
}

const byYear = new Map<number, ISODate[]>();

/** US bank holidays of a year. One on a Sunday is kept on the Monday after; for one on a Saturday, banks stay open the Friday before. */
export function bankHolidays(year: number): ISODate[] {
  const known = byYear.get(year);
  if (known) return known;
  const observed = (d: ISODate) => (weekday(d) === 0 ? addDays(d, 1) : d);
  const days = [
    ...[iso(year, 1, 1), iso(year, 6, 19), iso(year, 7, 4), iso(year, 11, 11), iso(year, 12, 25)].map(observed),
    nthWeekday(year, 1, 1, 3), // Martin Luther King Jr. Day
    nthWeekday(year, 2, 1, 3), // Presidents' Day
    nthWeekday(year, 5, 1, -1), // Memorial Day
    nthWeekday(year, 9, 1, 1), // Labor Day
    nthWeekday(year, 10, 1, 2), // Columbus Day
    nthWeekday(year, 11, 4, 4), // Thanksgiving
  ];
  byYear.set(year, days);
  return days;
}

const isOff = (d: ISODate) => [0, 6].includes(weekday(d)) || bankHolidays(Number(d.slice(0, 4))).includes(d);

function moved(date: ISODate, step: 1 | -1): ISODate {
  let d = date;
  for (let guard = 0; guard < 10 && isOff(d); guard++) d = addDays(d, step);
  return d;
}

/** Pay lands on the business day before when payday is a weekend or a bank holiday. */
export const businessDay = (date: ISODate): ISODate => moved(date, -1);
/** Most bills are taken on the business day after instead. */
export const businessDayAfter = (date: ISODate): ISODate => moved(date, 1);
