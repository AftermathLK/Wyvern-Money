import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  effectiveTargetMonth,
  envelopePoints,
  finishMonth,
  monthlyPace,
  monthRange,
  monthsBetween,
  neededMonthly,
  repeatLabel,
  summarizeGoal,
  type GoalInput,
  type GoalPoint,
} from "./goals";

const DEC = "2026-12";

const points = (from: string, values: (number | null)[]): GoalPoint[] =>
  monthRange(from, values.length).map((month, i) => ({ month, cents: values[i] }));

describe("target months", () => {
  test("months between two months", () => {
    assert.equal(monthsBetween("2026-12", "2027-08"), 8);
    assert.equal(monthsBetween("2026-12", "2026-12"), 0);
    assert.equal(monthsBetween("2027-02", "2026-11"), -3);
    // A finish thousands of years off has a five-digit year.
    assert.equal(monthsBetween("2026-06", "12036-12"), 10_010 * 12 + 6);
  });

  test("a goal that doesn't repeat keeps its month, even when it has passed", () => {
    assert.equal(effectiveTargetMonth("2027-08", null, DEC), "2027-08");
    assert.equal(effectiveTargetMonth("2026-08", null, DEC), "2026-08");
    assert.equal(effectiveTargetMonth(null, 12, DEC), null);
  });

  test("a sinking fund moves on to its next month once the month has passed, not during it", () => {
    assert.equal(effectiveTargetMonth("2026-08", 12, DEC), "2027-08");
    assert.equal(effectiveTargetMonth("2026-12", 12, DEC), "2026-12");
    assert.equal(effectiveTargetMonth("2024-03", 12, DEC), "2027-03");
    assert.equal(effectiveTargetMonth("2026-06", 6, DEC), "2026-12");
    assert.equal(effectiveTargetMonth("2026-05", 3, DEC), "2027-02");
  });

  test("repeat labels", () => {
    assert.equal(repeatLabel(12), "Every year");
    assert.equal(repeatLabel(5), "Every 5 months");
    assert.equal(repeatLabel(null), null);
  });
});

describe("needed each month", () => {
  test("the rest spread over the months before the target month", () => {
    // Dec through Jul: 8 months to be ready by the start of August.
    assert.equal(neededMonthly(120_000, monthsBetween(DEC, "2027-08")), 15_000);
  });

  test("rounded up to the cent, so the last month never falls short", () => {
    assert.equal(neededMonthly(100_000, 3), 33_334);
    assert.equal(neededMonthly(1, 12), 1);
  });

  test("nothing when reached; no monthly figure when the month has come", () => {
    assert.equal(neededMonthly(0, 5), 0);
    assert.equal(neededMonthly(-500, 5), 0);
    assert.equal(neededMonthly(10_000, 0), null);
    assert.equal(neededMonthly(10_000, -2), null);
  });
});

describe("pace", () => {
  test("the average change over the last three complete months, the current month left out", () => {
    // Sep 1,000 · Oct 1,300 · Nov 1,450 · ... end of Aug 700; Dec (partial) jumps to 9,000.
    const p = points("2026-12", [70_000, 100_000, 130_000, 145_000, 900_000]);
    assert.deepEqual(monthlyPace(p, DEC), { cents: 25_000, months: 3 });
  });

  test("measured over fewer months when tracking began later", () => {
    const p = points("2026-12", [null, null, 100_000, 130_000, 135_000]);
    assert.deepEqual(monthlyPace(p, DEC), { cents: 30_000, months: 1 });
    const q = points("2026-12", [null, 40_000, 100_000, 130_000, 0]);
    assert.deepEqual(monthlyPace(q, DEC), { cents: 45_000, months: 2 });
  });

  test("a shrinking goal has a negative pace; unknown without last month's end", () => {
    const p = points("2026-12", [90_000, 80_000, 70_000, 60_000, 60_000]);
    assert.deepEqual(monthlyPace(p, DEC), { cents: -10_000, months: 3 });
    assert.equal(monthlyPace(points("2026-12", [90_000, 80_000, 70_000, null, 1]), DEC), null);
    assert.equal(monthlyPace(points("2026-12", [null, null, null, 70_000, 1]), DEC), null);
  });

  test("rounded to the cent", () => {
    assert.deepEqual(monthlyPace(points("2026-12", [0, 0, 0, 10_000, 0]), DEC), { cents: 3_333, months: 3 });
  });
});

describe("finish month", () => {
  test("ready by the start of the month after the last payment needed", () => {
    // 1,200 at 150 a month: Dec through Jul, ready by August.
    assert.equal(finishMonth(120_000, 15_000, DEC), "2027-08");
    assert.equal(finishMonth(100_000, 30_000, DEC), "2027-04");
  });

  test("this month when reached; never without money going in, or past 100 years", () => {
    assert.equal(finishMonth(0, null, DEC), DEC);
    assert.equal(finishMonth(10_000, 0, DEC), null);
    assert.equal(finishMonth(10_000, -500, DEC), null);
    assert.equal(finishMonth(10_000, null, DEC), null);
    assert.equal(finishMonth(100_000_000, 1, DEC), null);
    // 120,000 months: the year 12026, which once slipped past the cap.
    assert.equal(finishMonth(120_000, 1, DEC), null);
    assert.equal(finishMonth(36_906_386, 293, "2026-06", [{ month: "2027-02", cents: 1_311_857 }]), null);
  });

  test("money planned for single months comes on top", () => {
    const march = [{ month: "2027-03", cents: 60_000 }];
    // 15,000 a month Dec-Feb, then 60,000 + 15,000 in March: ready by April.
    assert.equal(finishMonth(120_000, 15_000, DEC, march), "2027-04");
    // Not enough yet in March: the rest at 15,000 a month.
    assert.equal(finishMonth(150_000, 15_000, DEC, march), "2027-06");
    // Reached before it comes.
    assert.equal(finishMonth(30_000, 15_000, DEC, march), "2027-02");
  });

  test("on its own, or against a shrinking pace", () => {
    const planned = [
      { month: "2028-03", cents: 60_000 },
      { month: "2027-03", cents: 60_000 },
    ];
    assert.equal(finishMonth(60_000, 0, DEC, planned), "2027-04");
    assert.equal(finishMonth(120_000, null, DEC, planned), "2028-04");
    assert.equal(finishMonth(130_000, 0, DEC, planned), null);
    // Losing 5,000 a month: December to March is four of them.
    assert.equal(finishMonth(40_000, -5_000, DEC, planned), "2027-04");
    assert.equal(finishMonth(40_001, -5_000, DEC, planned.slice(1)), null);
    // Past months don't count.
    assert.equal(finishMonth(10_000, 0, DEC, [{ month: "2026-11", cents: 10_000 }]), null);
  });
});

describe("summary", () => {
  const base: GoalInput = { targetCents: 120_000, currentCents: 0, targetMonth: "2027-08", repeatMonths: null, monthlyCents: null, points: [] };

  test("on track when the measured pace gets there by the target month", () => {
    const s = summarizeGoal({ ...base, currentCents: 30_000, points: points("2026-12", [0, 10_000, 20_000, 30_000, 30_000]) }, DEC);
    assert.equal(s.remainingCents, 90_000);
    assert.equal(s.progressBps, 2_500);
    assert.equal(s.monthsLeft, 8);
    assert.equal(s.neededCents, 11_250);
    assert.equal(s.paceFinish, "2027-09");
    assert.equal(s.status, "behind");
    // 84,000 to go at 12,000 a month: Dec through Jun, ready by July.
    const t = summarizeGoal({ ...base, currentCents: 36_000, points: points("2026-12", [0, 12_000, 24_000, 36_000, 36_000]) }, DEC);
    assert.equal(t.paceFinish, "2027-07");
    assert.equal(t.status, "on_track");
  });

  test("the pace wins over a typed plan; the plan stands in until there is a pace", () => {
    const withPlan = { ...base, monthlyCents: 20_000 };
    assert.equal(summarizeGoal(withPlan, DEC).status, "on_track");
    assert.equal(summarizeGoal(withPlan, DEC).planFinish, "2027-06");
    const slow = summarizeGoal({ ...withPlan, points: points("2026-12", [0, 1_000, 2_000, 3_000, 3_000]), currentCents: 3_000 }, DEC);
    assert.equal(slow.status, "behind");
    assert.equal(slow.planFinish, "2027-06");
    // A pace of 1¢ a month: thousands of years, so behind (it once read as on track).
    const crawl = summarizeGoal({ ...base, points: points("2026-12", [0, 1, 2, 3, 3]), currentCents: 3 }, DEC);
    assert.equal(crawl.paceFinish, null);
    assert.equal(crawl.status, "behind");
  });

  test("reached, due, open and unknown", () => {
    assert.equal(summarizeGoal({ ...base, currentCents: 150_000 }, DEC).status, "reached");
    assert.equal(summarizeGoal({ ...base, currentCents: 150_000 }, DEC).progressBps, 10_000);
    assert.equal(summarizeGoal({ ...base, targetMonth: "2026-12" }, DEC).status, "due");
    assert.equal(summarizeGoal({ ...base, targetMonth: "2026-10" }, DEC).status, "due");
    assert.equal(summarizeGoal({ ...base, targetMonth: "2026-10" }, DEC).neededCents, null);
    assert.equal(summarizeGoal({ ...base, targetMonth: null }, DEC).status, "open");
    assert.equal(summarizeGoal(base, DEC).status, "unknown");
  });

  test("a sinking fund whose month passed plans for the next one", () => {
    const s = summarizeGoal({ ...base, targetMonth: "2026-08", repeatMonths: 12, monthlyCents: 15_000 }, DEC);
    assert.equal(s.targetMonth, "2027-08");
    assert.equal(s.monthsLeft, 8);
    assert.equal(s.neededCents, 15_000);
    assert.equal(s.status, "on_track");
  });

  test("a planned bonus lowers what each month needs when it comes before the goal's month", () => {
    const at = (month: string, cents = 40_000) => summarizeGoal({ ...base, planned: [{ month, cents }] }, DEC);
    assert.equal(at("2027-03").neededCents, 10_000); // 80,000 over 8 months
    assert.equal(at("2027-08").neededCents, 15_000); // in the goal's own month: too late
    assert.equal(at("2026-11").neededCents, 15_000); // already past
    assert.equal(at("2027-03", 500_000).neededCents, 0);
  });

  test("and it counts toward being on track, alone or with the pace", () => {
    const planned = [{ month: "2027-03", cents: 120_000 }];
    const alone = summarizeGoal({ ...base, planned }, DEC);
    assert.equal(alone.plannedFinish, "2027-04");
    assert.equal(alone.status, "on_track");
    assert.equal(summarizeGoal({ ...base, planned: [{ month: "2027-03", cents: 50_000 }] }, DEC).status, "behind");
    const slow: GoalInput = { ...base, currentCents: 30_000, points: points("2026-12", [0, 10_000, 20_000, 30_000, 30_000]) };
    assert.equal(summarizeGoal(slow, DEC).status, "behind");
    const helped = summarizeGoal({ ...slow, planned: [{ month: "2027-03", cents: 20_000 }] }, DEC);
    assert.equal(helped.paceFinish, "2027-07");
    assert.equal(helped.status, "on_track");
    assert.equal(summarizeGoal({ ...base, currentCents: 120_000, planned }, DEC).status, "reached");
  });

  test("a balance below zero shows an empty bar", () => {
    assert.equal(summarizeGoal({ ...base, currentCents: -5_000 }, DEC).progressBps, 0);
    assert.equal(summarizeGoal({ ...base, currentCents: -5_000 }, DEC).remainingCents, 125_000);
  });
});

describe("series", () => {
  test("an envelope builds up by budget minus spending, and the bill empties it", () => {
    const months = monthRange("2026-09", 4); // Jun–Sep
    const history = [
      { month: "2026-06", budgeted: 10_000, used: 0 },
      { month: "2026-07", budgeted: 10_000, used: 0 },
      { month: "2026-08", budgeted: 10_000, used: 30_000 },
      { month: "2026-09", budgeted: 10_000, used: 0 },
    ];
    assert.deepEqual(
      envelopePoints(history, months).map((p) => p.cents),
      [10_000, 20_000, 0, 10_000],
    );
    assert.deepEqual(
      envelopePoints(history, monthRange("2026-11", 2)).map((p) => p.cents),
      [10_000, 10_000],
    );
  });

  test("month range ends with this month", () => {
    assert.deepEqual(monthRange("2027-02", 3), ["2026-12", "2027-01", "2027-02"]);
  });
});
