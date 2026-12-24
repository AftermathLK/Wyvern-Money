import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, addMonths, daysInMonth, type ISODate } from "@/lib/dates";
import { businessDay, businessDayAfter } from "./business-days";
import { twiceAMonth, twiceAMonthText, twoWeeksOrTwiceAMonth } from "./cadence";

type Move = (d: ISODate) => ISODate;
const asIs: Move = (d) => d;
/** `n` paydays of two days of the month, from a month on, moved off weekends and holidays. */
const twice = (days: [number, number], from: string, n: number, move: Move = businessDay) =>
  Array.from({ length: Math.ceil(n / 2) }, (_, i) => addMonths(from, i))
    .flatMap((m) => days.map((day) => move(`${m}-${String(Math.min(day, daysInMonth(m))).padStart(2, "0")}`)))
    .slice(0, n);
const everyTwoWeeks = (from: ISODate, n: number, move: Move = businessDay) => Array.from({ length: n }, (_, i) => move(addDays(from, i * 14)));
const read = (dates: ISODate[]) => {
  const c = twoWeeksOrTwiceAMonth(dates);
  if (c.frequency === "biweekly") return "two weeks";
  const [first, second] = twiceAMonth(Number(c.anchor.slice(8)));
  return `${first} & ${c.monthEnd ? "last" : second}`;
};

describe("twice a month", () => {
  test("which two days an anchor means", () => {
    assert.deepEqual([1, 15, 30, 16, 31, 5, 20, 10].map(twiceAMonth), [[1, 15], [15, 30], [15, 30], [1, 16], [16, 31], [5, 20], [5, 20], [10, 25]]);
    assert.deepEqual([1, 15, 31, 8, 12].map(twiceAMonthText), ["the 1st and the 15th", "the 15th and the 30th", "the 16th and the 31st", "the 8th and the 23rd", "the 12th and the 27th"]);
  });

  test("the days people are paid on, moved off weekends and holidays", () => {
    // Sunday the 1st pays on Friday January 30; the 15th of February is a Sunday too.
    assert.deepEqual(twice([1, 15], "2026-01", 5), ["2025-12-31", "2026-01-15", "2026-01-30", "2026-02-13", "2026-02-27"]);
    assert.equal(read(twice([1, 15], "2026-01", 7)), "1 & 15");
    assert.equal(read(twice([15, 31], "2026-01", 6)), "15 & last");
    assert.equal(read(twice([10, 25], "2026-01", 6)), "10 & 25");
    assert.equal(read(twice([1, 16], "2026-03", 8)), "1 & 16");
    assert.equal(read(twice([16, 31], "2026-03", 8)), "16 & 31");
    assert.equal(read(twice([1, 15], "2026-03", 8, businessDayAfter)), "1 & 15", "bills are taken the day after instead");
  });

  test("February and March are four weeks apart: the exact days say twice a month, Fridays don't", () => {
    assert.equal(read(["2026-02-02", "2026-02-16", "2026-03-02"]), "two weeks");
    assert.equal(read(["2027-02-01", "2027-02-15", "2027-03-01", "2027-03-15"]), "1 & 15");
    assert.equal(read(["2026-01-30", "2026-02-13", "2026-02-27", "2026-03-13"]), "two weeks", "as long as nothing says otherwise");
    assert.equal(read(["2026-01-30", "2026-02-13", "2026-02-27", "2026-03-13", "2026-04-01"]), "1 & 15");
  });
});

describe("every two weeks", () => {
  test("three or four paydays that look like twice a month", () => {
    assert.equal(read(["2026-01-09", "2026-01-23", "2026-02-06"]), "two weeks");
    assert.equal(read(everyTwoWeeks("2026-03-06", 4)), "two weeks");
  });

  test("a payday moved by a holiday doesn't move the schedule", () => {
    const c = twoWeeksOrTwiceAMonth(["2026-10-15", "2026-10-29", "2026-11-12", "2026-11-25"]); // Thanksgiving is the 26th
    assert.deepEqual([c.frequency, c.anchor, c.onBps], ["biweekly", "2026-11-26", 10_000]);
  });
});

test("three years of paydays, from every start: six checks are enough", () => {
  const wrong: string[] = [];
  for (let i = 0; i < 36; i++) {
    const from = addMonths("2025-01", i);
    for (const days of [[1, 15], [15, 31], [5, 20], [10, 25]] as [number, number][]) {
      if (read(twice(days, from, 6)) !== `${days[0]} & ${days[1] === 31 ? "last" : days[1]}`) wrong.push(`${from} ${days}`);
    }
    for (const move of [businessDay, asIs]) assert.equal(read(everyTwoWeeks(addDays("2025-01-03", i * 21), 6, move)), "two weeks");
  }
  // December 31, January 15, January 30, February 13, February 27, March 13: the 15th and the last day, or the 1st and the
  // 15th paid early. April's checks say which.
  assert.deepEqual(wrong, ["2025-01 1,15", "2026-01 1,15"]);
  for (const from of ["2025-01", "2026-01"]) assert.equal(read(twice([1, 15], from, 7)), "1 & 15");
});
