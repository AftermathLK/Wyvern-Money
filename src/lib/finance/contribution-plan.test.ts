import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import { emptyFigures, type PaystubField } from "@/lib/import/paystub";
import { contributionPlan } from "./contribution-plan";
import { NO_SETTINGS, type ContributionSettings } from "./contributions";
import type { PayStub } from "./pay-history";

// Synthetic pay: made-up employers and amounts.

const d = (s: string) => s as ISODate;
let n = 0;
type Figures = Partial<Record<PaystubField, number>>;

function stub(payDate: string, current: Figures, ytd: Figures = {}, employer = "Acme Widgets"): PayStub {
  const figures = emptyFigures();
  for (const [k, v] of Object.entries({ gross: 400_000, net: 250_000, ...current })) figures[k as PaystubField].current = v;
  for (const [k, v] of Object.entries(ytd)) figures[k as PaystubField].ytd = v;
  return { id: `s${++n}`, employer, payDate: d(payDate), figures, earnings: [] };
}

/** Checks every two weeks from `first`, each putting in what `of` says, with the year to date kept. */
function run(first: string, count: number, of: (i: number, date: string) => Figures, employer?: string): PayStub[] {
  const so: Record<string, number> = {};
  return Array.from({ length: count }, (_, i) => {
    const date = addDays(d(first), i * 14);
    const f = of(i, date);
    const ytd: Figures = {};
    for (const k of ["retirement", "roth", "hsa", "employerHsa"] as const) {
      const key = `${date.slice(0, 4)}|${k}`;
      so[key] = (so[key] ?? 0) + (f[k] ?? 0);
      if (so[key]) ytd[k] = so[key];
    }
    return stub(date, f, ytd, employer);
  });
}

const FAMILY: ContributionSettings = { birthYear: null, hsaCoverage: "family" };

describe("what a check puts in", () => {
  test("a percent: the same share of checks of different sizes", () => {
    const list = run("2026-01-09", 12, (i) => (i === 4 ? { gross: 900_000, retirement: 90_000 } : { retirement: 40_000 }));
    const plan = contributionPlan(list, NO_SETTINGS, d("2026-06-20"))!;
    assert.deepEqual(plan.election, { kind: "percent", bps: 1000 });
    assert.equal(plan.usualPay, 400_000);
    assert.equal(plan.years[0].retirement, 11 * 40_000 + 90_000);
  });

  test("an amount: the same dollars whatever the check", () => {
    const list = run("2026-01-09", 12, (i) => ({ gross: i === 4 ? 900_000 : 400_000, retirement: 41_200 }));
    const plan = contributionPlan(list, NO_SETTINGS, d("2026-06-20"))!;
    assert.deepEqual(plan.election, { kind: "amount", cents: 41_200 });
    assert.ok(plan.years[0].checks.every((c) => c.extra === 0));
  });

  test("with checks all alike, a whole or half percent is a percent and anything else an amount", () => {
    const of = (retirement: number) => contributionPlan(run("2026-01-09", 6, () => ({ retirement })), NO_SETTINGS, d("2026-03-25"))!.election;
    assert.deepEqual(of(26_000), { kind: "percent", bps: 650 });
    assert.deepEqual(of(41_200), { kind: "amount", cents: 41_200 });
  });

  test("imputed income and the employer's HSA money aren't pay", () => {
    const list = run("2026-01-09", 8, (i) => ({ gross: 400_500 + (i ? 0 : 100_000), imputed: 500, employerHsa: i ? 0 : 100_000, retirement: 40_000 }));
    const plan = contributionPlan(list, NO_SETTINGS, d("2026-04-20"))!;
    assert.deepEqual([plan.usualPay, plan.election], [400_000, { kind: "percent", bps: 1000 }]);
    assert.equal(plan.years[0].hsaEmployer, 100_000);
  });

  test("pre-tax and Roth together", () => {
    const plan = contributionPlan(run("2026-01-09", 6, () => ({ retirement: 20_000, roth: 20_000 })), NO_SETTINGS, d("2026-03-25"))!;
    assert.deepEqual(plan.election, { kind: "percent", bps: 1000 });
    assert.equal(plan.years[0].retirement, 240_000);
  });

  test("nothing out of the newest check: none, though the year's total stays", () => {
    const plan = contributionPlan(run("2026-01-09", 10, (i) => (i < 7 ? { retirement: 40_000 } : {})), NO_SETTINGS, d("2026-05-20"))!;
    assert.deepEqual([plan.election, plan.years[0].retirement, plan.hasRetirement], [null, 280_000, true]);
  });
});

describe("the year", () => {
  // 25% of 400,000 a check: the 2026 limit of 24,500.00 is reached on the 25th check.
  const full = run("2026-01-02", 26, (i) => ({ retirement: i < 24 ? 100_000 : i === 24 ? 50_000 : 0, hsa: 25_000 }));

  test("at the limit: the check that reached it, and the percent from before it", () => {
    const plan = contributionPlan(full, FAMILY, d("2026-12-20"))!;
    assert.equal(plan.years[0].reachedOn, "2026-12-04");
    assert.deepEqual(plan.election, { kind: "percent", bps: 2500 });
    assert.equal(plan.years[0].limits.deferral, 2_450_000);
    assert.deepEqual(plan.years[0].points.at(-1), { date: "2026-12-04", cents: 2_450_000 });
    assert.deepEqual([plan.hsaPerCheck, plan.years[0].hsaOwn], [25_000, 650_000]);
  });

  test("the checks to come, this year and next; New Year's payday lands in December", () => {
    const plan = contributionPlan(full, FAMILY, d("2026-12-20"))!;
    assert.deepEqual(plan.years[0].checks.map((c) => c.date), ["2026-12-31"]);
    assert.deepEqual(plan.moved, { due: "2027-01-01", date: "2026-12-31" });
    const next = plan.years[1];
    assert.equal(next.year, 2027);
    assert.deepEqual([next.checks[0].date, next.checks.at(-1)!.date, next.checks.length], ["2027-01-15", "2027-12-31", 26], "New Year's Day 2028 is a Saturday: banks are open the Friday before");
    assert.deepEqual([next.retirement, next.reachedOn], [0, null]);
  });

  test("someone 50 or over stopped at the plain limit, or goes on past it", () => {
    const stopped = contributionPlan(full, { birthYear: 1970, hsaCoverage: null }, d("2026-12-20"))!;
    assert.deepEqual([stopped.years[0].reachedOn, stopped.years[0].limits.deferral, stopped.election], [null, 3_250_000, { kind: "percent", bps: 2500 }]);
    assert.equal(stopped.stopped, true); // nothing comes out this year, the percent again next year
    assert.equal(contributionPlan(full, NO_SETTINGS, d("2027-01-05"))!.stopped, false);
    const past = contributionPlan(run("2026-01-02", 26, () => ({ retirement: 100_000 })), NO_SETTINGS, d("2026-12-20"))!;
    assert.deepEqual([past.years[0].limits.catchUp, past.years[0].retirement, past.years[0].reachedOn], [800_000, 2_600_000, null]);
    assert.deepEqual(past.election, { kind: "percent", bps: 2500 });
  });

  test("earlier years, newest first", () => {
    const plan = contributionPlan([...run("2025-01-03", 20, () => ({ retirement: 40_000, hsa: 10_000 })), ...run("2026-01-02", 8, () => ({ retirement: 40_000 }))], NO_SETTINGS, d("2026-04-20"))!;
    assert.deepEqual(plan.past, [{ year: 2025, retirement: 800_000, limit: 2_350_000, reachedOn: null, hsaOwn: 200_000, hsaEmployer: 0, through: "2025-09-26" }]);
  });

  test("two jobs share the year's limit; the checks to come are the better paid one's", () => {
    const plan = contributionPlan(
      [...run("2026-01-09", 8, () => ({ retirement: 40_000 })), ...run("2026-01-16", 8, () => ({ gross: 100_000, net: 80_000, retirement: 10_000 }), "Beta Bakery")],
      NO_SETTINGS,
      d("2026-04-28"),
    )!;
    assert.equal(plan.years[0].retirement, 400_000);
    assert.deepEqual([plan.employer, plan.others, plan.usualPay], ["Acme Widgets", ["Beta Bakery"], 400_000]);
    assert.equal(plan.years[0].points.at(-1)!.cents, 400_000);
  });

  test("the same stub twice counts once; a stub with no year to date counts by its amounts", () => {
    const list = run("2026-01-09", 6, () => ({ retirement: 40_000 }));
    const copy = { ...list[2], id: "copy" };
    assert.equal(contributionPlan([...list, copy], NO_SETTINGS, d("2026-03-25"))!.years[0].retirement, 240_000);
    for (const s of list) s.figures.retirement.ytd = null;
    assert.equal(contributionPlan(list, NO_SETTINGS, d("2026-03-25"))!.years[0].retirement, 240_000);
  });

  test("two checks on one day: the year's money is the same whichever was added first", () => {
    const regular = stub("2026-06-12", { gross: 100_000, retirement: 10_000 }, { gross: 100_000, retirement: 10_000 });
    const bonus = stub("2026-06-12", { gross: 50_000, net: 30_000, retirement: 5_000 }, { gross: 150_000, retirement: 15_000 });
    const plans = [[regular, bonus], [bonus, regular]].map((s) => contributionPlan(s, NO_SETTINGS, d("2026-06-20")));
    assert.deepEqual(plans[0], plans[1]);
    assert.ok(JSON.stringify(plans[0]).includes("15000"));
  });

  test("no regular pay coming in: the totals, with no checks ahead", () => {
    const plan = contributionPlan(run("2026-01-09", 6, () => ({ retirement: 40_000 })), NO_SETTINGS, d("2026-11-20"))!;
    assert.deepEqual([plan.employer, plan.years[0].checks.length, plan.years[0].retirement], [null, 0, 240_000]);
  });

  test("no 401(k) or HSA on any stub: nothing to show", () => {
    assert.equal(contributionPlan(run("2026-01-09", 6, () => ({})), NO_SETTINGS, d("2026-03-25")), null);
    assert.equal(contributionPlan([], NO_SETTINGS, d("2026-03-25")), null);
  });
});

describe("the employer's HSA money", () => {
  const lump = (i: number) => (i === 2 ? { gross: 500_000, employerHsa: 100_000, hsa: 10_000 } : { hsa: 10_000 });

  test("a yearly lump: expected until it's in, then again next year", () => {
    const last = run("2025-01-10", 25, lump);
    const before = contributionPlan([...last, ...run("2026-01-09", 2, lump)], FAMILY, d("2026-01-28"))!.years;
    assert.deepEqual(before.map((y) => [y.hsaOwn, y.hsaEmployer, y.hsaExpected]), [[20_000, 0, 100_000], [0, 0, 100_000]]);
    const after = contributionPlan([...last, ...run("2026-01-09", 8, lump)], FAMILY, d("2026-04-20"))!.years;
    assert.deepEqual(after.map((y) => [y.hsaOwn, y.hsaEmployer, y.hsaExpected]), [[80_000, 100_000, 0], [0, 0, 100_000]]);
  });

  test("a part every check: the rest of the year's, as last year", () => {
    const each = () => ({ gross: 405_000, employerHsa: 5_000, hsa: 10_000 });
    const [now, next] = contributionPlan([...run("2025-01-10", 26, each), ...run("2026-01-09", 6, each)], FAMILY, d("2026-03-25"))!.years;
    assert.deepEqual([now.hsaEmployer, now.hsaExpected, next.hsaExpected], [30_000, 100_000, 130_000]);
  });
});

describe("extra pay", () => {
  const list = (bonus401k: number) => run("2025-12-26", 20, (i) => (i === 4 ? { gross: 1_400_000, net: 900_000, retirement: bonus401k } : { retirement: 40_000 }));

  test("a bonus shows on the checks one and two years on", () => {
    const plan = contributionPlan(list(140_000), NO_SETTINGS, d("2026-09-20"))!;
    assert.deepEqual(plan.years.flatMap((y) => y.checks).filter((c) => c.extra), [{ date: "2027-02-19", pay: 400_000, extra: 1_000_000 }]);
  });

  test("but not when the plan takes nothing from it", () => {
    const plan = contributionPlan(list(40_000), NO_SETTINGS, d("2026-09-20"))!;
    assert.ok(plan.years.flatMap((y) => y.checks).every((c) => c.extra === 0));
  });
});
