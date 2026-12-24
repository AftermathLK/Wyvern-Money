import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import { electionOptions, evenElection, formatPercent, fromCheck, NO_SETTINGS, pace, parseElection, yearLimits, type Election, type PaceCheck } from "./contributions";

const d = (s: string) => s as ISODate;
const percent = (bps: number): Election => ({ kind: "percent", bps });
const amount = (cents: number): Election => ({ kind: "amount", cents });

/** `count` checks two weeks apart. */
const checks = (first: string, count: number, pay: number, extra: Record<number, number> = {}): PaceCheck[] =>
  Array.from({ length: count }, (_, i) => ({ date: addDays(d(first), i * 14), pay, extra: extra[i] ?? 0 }));

describe("the year's limits", () => {
  test("the plain ones, with no HSA limit until the coverage is picked", () => {
    assert.deepEqual(yearLimits(2027, NO_SETTINGS), { deferral: 2_550_000, catchUp: 0, hsa: null, hsaCatchUp: 0, from: null });
    assert.equal(yearLimits(2027, { birthYear: null, hsaCoverage: "self" }).hsa, 450_000);
    assert.equal(yearLimits(2027, { birthYear: null, hsaCoverage: "family" }).hsa, 900_000);
  });

  test("catch-up from 50, more at 60 to 63, and the HSA's from 55, by the age at the year's end", () => {
    const at = (age: number) => yearLimits(2026, { birthYear: 2026 - age, hsaCoverage: "family" });
    assert.deepEqual([at(49).deferral, at(49).catchUp, at(49).hsa], [2_450_000, 0, 875_000]);
    assert.deepEqual([at(50).deferral, at(50).catchUp, at(50).hsa], [3_250_000, 800_000, 875_000]);
    assert.deepEqual([at(55).deferral, at(55).hsa, at(55).hsaCatchUp], [3_250_000, 975_000, 100_000]);
    assert.deepEqual([at(59).catchUp, at(60).catchUp, at(63).catchUp, at(64).catchUp], [800_000, 1_125_000, 1_125_000, 800_000]);
  });

  test("stubs past the plain limit mean catch-up, unless the birth year says otherwise", () => {
    assert.equal(yearLimits(2026, NO_SETTINGS, true).deferral, 3_250_000);
    assert.equal(yearLimits(2026, { birthYear: 1990, hsaCoverage: null }, true).deferral, 2_450_000);
  });

  test("a year not announced yet borrows the latest one, and says so; one before the table has none", () => {
    assert.equal(yearLimits(2040, NO_SETTINGS).deferral, yearLimits(yearLimits(2040, NO_SETTINGS).from!, NO_SETTINGS).deferral);
    assert.deepEqual(yearLimits(2010, NO_SETTINGS), { deferral: null, catchUp: 0, hsa: null, hsaCatchUp: 0, from: null });
  });
});

describe("pace", () => {
  test("a percent of each check, until the year's end", () => {
    const p = pace(100_000, 2_500_000, checks("2027-01-08", 26, 400_000), percent(1000), false);
    assert.deepEqual([p.total, p.reachedOn, p.after], [100_000 + 26 * 40_000, null, 0]);
    assert.equal(p.points.length, 26);
    assert.equal(p.points[0].cents, 140_000);
  });

  test("stops at the limit: the check that reaches it, and how many are left after", () => {
    const p = pace(0, 1_000_000, checks("2027-01-08", 26, 400_000), percent(1000), false);
    assert.deepEqual([p.total, p.reachedOn, p.after], [1_000_000, "2027-12-10", 1]);
    const part = pace(0, 1_010_000, checks("2027-01-08", 26, 400_000), percent(1000), false);
    assert.deepEqual([part.total, part.reachedOn, part.after], [1_010_000, "2027-12-24", 0]);
  });

  test("extra pay counts only when asked, and only for a percent", () => {
    const list = checks("2027-01-08", 10, 400_000, { 2: 1_000_000 });
    assert.equal(pace(0, null, list, percent(1000), false).total, 400_000);
    assert.equal(pace(0, null, list, percent(1000), true).total, 500_000);
    assert.equal(pace(0, null, list, amount(30_000), true).total, 300_000);
  });

  test("within a dollar counts as reached, and nothing is left to do", () => {
    const p = pace(999_950, 1_000_000, checks("2027-01-08", 3, 400_000), percent(1000), false);
    assert.deepEqual([p.total, p.reachedOn, p.after], [999_950, null, 3]);
    assert.equal(evenElection(999_950, 1_000_000, checks("2027-01-08", 3, 400_000), "percent", false), null);
  });
});

describe("reaching the limit on the last check", () => {
  const year = checks("2027-01-08", 26, 400_000, { 3: 1_600_000 });

  test("the percent, rounded up to a tenth, gets there on the last one", () => {
    const even = evenElection(0, 2_550_000, year, "percent", false);
    assert.deepEqual(even, percent(2460)); // 25,500 of 104,000
    assert.equal(pace(0, 2_550_000, year, even!, false).reachedOn, year.at(-1)!.date);
    const withBonus = evenElection(0, 2_550_000, year, "percent", true);
    assert.deepEqual(withBonus, percent(2130)); // of 120,000
    assert.equal(pace(0, 2_550_000, year, withBonus!, true).reachedOn, year.at(-1)!.date);
  });

  test("an amount a check", () => {
    const even = evenElection(350_000, 900_000, checks("2027-07-09", 13, 400_000), "amount", false);
    assert.deepEqual(even, amount(42_308));
    assert.equal(pace(350_000, 900_000, checks("2027-07-09", 13, 400_000), even!, false).reachedOn, "2027-12-24");
  });

  test("none when the checks are too few or too small", () => {
    assert.equal(evenElection(0, 2_550_000, [], "percent", false), null);
    assert.equal(evenElection(0, 2_550_000, checks("2027-12-10", 2, 400_000), "percent", false), null);
    assert.equal(evenElection(0, 2_550_000, checks("2027-12-10", 2, 400_000), "amount", false), null);
  });

  test("options: today's, and the whole percents around it, the largest first", () => {
    const list = electionOptions(0, 2_550_000, year, percent(3000), "percent", false);
    assert.deepEqual(list.map((o) => [o.election, o.now]), [
      [percent(3000), true],
      [percent(2500), false],
      [percent(2400), false],
    ]);
    assert.equal(list[2].pace.reachedOn, null);
    // Today's is one of them already; with none, only those two.
    assert.deepEqual(electionOptions(0, 2_550_000, year, percent(2500), "percent", false).map((o) => o.now), [true, false]);
    assert.deepEqual(electionOptions(0, 2_550_000, year, null, "percent", false).map((o) => o.now), [false, false]);
    assert.deepEqual(electionOptions(0, 2_600_000, year, amount(90_000), "amount", false).map((o) => o.election), [amount(100_000), amount(90_000)]);
  });
});

test("typed and shown elections", () => {
  assert.deepEqual(["19", "16.4%", " 5.25 ", "100"].map((t) => parseElection(t, "percent")), [percent(1900), percent(1640), percent(525), percent(10_000)]);
  for (const bad of ["", "0", "101", "1.234", "-5", "abc"]) assert.equal(parseElection(bad, "percent"), null, bad);
  assert.deepEqual(parseElection("$250.50", "amount"), amount(25_050));
  assert.equal(parseElection("0", "amount"), null);
  assert.deepEqual([1900, 1640, 525, 5].map(formatPercent), ["19%", "16.4%", "5.25%", "0.05%"]);
  assert.deepEqual([fromCheck(percent(1900), 250_001), fromCheck(amount(500), 250_001)], [47_500, 500]);
});
