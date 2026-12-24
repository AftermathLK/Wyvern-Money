import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  earliestRetirement,
  lastingSpending,
  normals,
  parseRateBps,
  percentile,
  planProblem,
  planSchema,
  project,
  rateText,
  seededRandom,
  simulate,
  withDefaults,
  yearlyReturn,
  type RetirementPlan,
} from "./retirement";

const YEAR = 2026;
/** A plan for someone `age` today, with nothing in it but what a test sets. */
const plan = (age: number, over: Partial<RetirementPlan> = {}): RetirementPlan => ({
  birthYear: YEAR - age,
  retireAge: 65,
  endAge: 95,
  accountIds: [],
  otherCents: 0,
  contributionCents: 0,
  spendingCents: 0,
  returnBps: 0,
  retiredReturnBps: 0,
  volatilityBps: 0,
  retiredVolatilityBps: 0,
  inflationBps: 0,
  incomes: [],
  events: [],
  ...over,
});
const cent = (x: number) => Math.round(x);

describe("retirement: the projection is compound interest", () => {
  it("savings and yearly contributions grow as the formula says (worked by hand)", () => {
    // $100,000 at 5% for 10 years = $162,889.46; $10,000 at the end of each year = $125,778.93. Together $288,668.39.
    const p = project(plan(40, { retireAge: 50, endAge: 51, contributionCents: 1_000_000, returnBps: 500 }), 10_000_000, YEAR);
    assert.equal(p.currentAge, 40);
    assert.equal(cent(p.atRetirement!.nominal), 28_866_839);
    assert.equal(p.rows.filter((r) => r.contribution > 0).length, 10);
  });
  it("contributions in today's dollars rise with inflation: the growing-annuity formula", () => {
    // 10,000 × 1.03 × (1.05^10 − 1.03^10) ÷ 0.02 = $146,763.80, plus $162,889.46 = $309,653.26.
    const p = project(plan(40, { retireAge: 50, endAge: 51, contributionCents: 1_000_000, returnBps: 500, inflationBps: 300 }), 10_000_000, YEAR);
    assert.equal(cent(p.atRetirement!.nominal), 30_965_326);
    assert.equal(cent(p.atRetirement!.real), cent(30_965_326.0106 / 1.03 ** 10));
  });
  it("a return equal to inflation keeps today's dollars still", () => {
    const p = project(plan(50, { returnBps: 300, retiredReturnBps: 300, inflationBps: 300 }), 10_000_000, YEAR);
    assert.equal(cent(p.atEnd.real), 10_000_000);
    assert.equal(cent(p.atEnd.nominal), cent(10_000_000 * 1.03 ** 45));
  });
  it("each year adds up: start + growth + money in − spending = end", () => {
    const p = project(
      plan(60, {
        retireAge: 63,
        endAge: 70,
        contributionCents: 500_000,
        spendingCents: 3_000_000,
        returnBps: 600,
        retiredReturnBps: 400,
        inflationBps: 250,
        incomes: [{ label: "Pension", cents: 1_000_000, fromAge: 64, inflates: false }],
        events: [{ label: "Car", cents: -2_500_000, age: 66, untilAge: null }],
      }),
      20_000_000,
      YEAR,
    );
    let before = p.start;
    for (const r of p.rows) {
      assert.equal(r.start, before);
      assert.ok(Math.abs(r.start + r.growth + r.contribution + r.income + r.events - r.spending + r.shortfall - r.end) < 1e-6);
      before = r.end;
    }
  });
});

describe("retirement: in retirement", () => {
  it("savings run out the year they fall short", () => {
    // $100,000, $10,000 a year from 65, nothing earned: ten years, then 75 falls short.
    const p = project(plan(65, { endAge: 80, spendingCents: 1_000_000 }), 10_000_000, YEAR);
    assert.equal(p.atRetirement, null);
    assert.equal(p.rows.find((r) => r.age === 74)!.end, 0);
    assert.equal(p.rows.find((r) => r.age === 74)!.shortfall, 0);
    assert.equal(p.runsOutAge, 75);
    assert.equal(p.rows.find((r) => r.age === 79)!.shortfall, 1_000_000);
  });
  it("a year that comes out exactly even lasts; a cent less falls short, in the projection and in every market", () => {
    // $18,800 at 7% against $18,800 of spending at 7% inflation: both are $20,116 at the year's end.
    const even = plan(65, { endAge: 66, spendingCents: 1_880_000, retiredReturnBps: 700, inflationBps: 700 });
    const at = (start: number) => {
      const p = project(even, start, YEAR);
      return [p.runsOutAge, p.rows[0].end, cent(p.rows[0].shortfall), simulate(even, start, YEAR, 1, 10).lastsShare];
    };
    assert.deepEqual(at(1_880_000), [null, 0, 0, 1]);
    assert.deepEqual(at(1_879_999), [65, 0, 1, 0]);
    assert.equal(cent(at(1_880_001)[1]!), 1);
    assert.equal(lastingSpending(even, 1_880_000, YEAR), 1_880_000);
    assert.equal(lastingSpending(even, 1_879_999, YEAR), 1_879_900);
    // The same at every rate, over ten years drawn down to nothing.
    for (let bps = 25; bps <= 1_200; bps += 25) {
      const p = plan(65, { endAge: 75, spendingCents: 1_000_000, retiredReturnBps: bps, inflationBps: bps });
      assert.equal(project(p, 10_000_000, YEAR).runsOutAge, null, `${bps}`);
      assert.equal(simulate(p, 10_000_000, YEAR, 1, 2).lastsShare, 1, `${bps}`);
      assert.equal(lastingSpending(p, 10_000_000, YEAR), 1_000_000, `${bps}`);
    }
  });
  it("incomes start at their age; one that doesn't rise with inflation is paid as typed", () => {
    // $100,000; $30,000 a year; a $5,000 pension from 65 and $20,000 Social Security from 67.
    const flat = plan(65, {
      endAge: 70,
      spendingCents: 3_000_000,
      incomes: [
        { label: "Social Security", cents: 2_000_000, fromAge: 67, inflates: true },
        { label: "Pension", cents: 500_000, fromAge: 65, inflates: false },
      ],
    });
    assert.deepEqual(
      project(flat, 10_000_000, YEAR).rows.map((r) => cent(r.end)),
      [7_500_000, 5_000_000, 4_500_000, 4_000_000, 3_500_000],
    );
    const rows = project({ ...flat, inflationBps: 200 }, 10_000_000, YEAR).rows;
    assert.equal(cent(rows[2].income), cent(2_000_000 * 1.02 ** 3 + 500_000));
  });
  it("events happen once, or every year through their last age", () => {
    const p = project(
      plan(40, {
        retireAge: 60,
        endAge: 61,
        events: [
          { label: "Lessons", cents: -100_000, age: 41, untilAge: 43 },
          { label: "Car", cents: -2_000_000, age: 45, untilAge: null },
          { label: "Inheritance", cents: 5_000_000, age: 50, untilAge: null },
        ],
      }),
      10_000_000,
      YEAR,
    );
    assert.deepEqual(
      p.rows.filter((r) => r.events !== 0).map((r) => [r.age, r.events]),
      [
        [41, -100_000],
        [42, -100_000],
        [43, -100_000],
        [45, -2_000_000],
        [50, 5_000_000],
      ],
    );
    assert.equal(p.atRetirement!.nominal, 12_700_000);
  });
});

describe("retirement: what lasts", () => {
  it("spending that lasts with nothing earned is savings ÷ years", () => {
    assert.equal(lastingSpending(plan(65, { endAge: 85 }), 10_000_000, YEAR), 500_000);
  });
  it("at 5% it is the annuity payment: $8,024.26, so $8,024", () => {
    assert.equal(lastingSpending(plan(65, { endAge: 85, retiredReturnBps: 500 }), 10_000_000, YEAR), 802_400);
  });
  it("rising with 3% inflation it is the growing annuity: $6,081.35, so $6,081", () => {
    const q = 1.03 / 1.05;
    const payment = 10_000_000 / ((q * (1 - q ** 20)) / (1 - q));
    assert.equal(lastingSpending(plan(65, { endAge: 85, retiredReturnBps: 500, inflationBps: 300 }), 10_000_000, YEAR), Math.floor(payment / 100) * 100);
    assert.equal(Math.floor(payment / 100) * 100, 608_100);
  });
  it("is null when an event alone empties the savings", () => {
    const p = plan(65, { endAge: 70, events: [{ label: "Roof", cents: -20_000_000, age: 66, untilAge: null }] });
    assert.equal(lastingSpending(p, 10_000_000, YEAR), null);
  });
  it("the earliest age to retire: 100,000 + 10,000 a year working ≥ 20,000 a year retired, from 64", () => {
    const p = plan(60, { endAge: 70, contributionCents: 1_000_000, spendingCents: 2_000_000 });
    assert.equal(earliestRetirement(p, 10_000_000, YEAR), 64);
    // Retiring at 63: $130,000 pays six years (63 to 68), and 69 falls short.
    assert.equal(project({ ...p, retireAge: 63 }, 10_000_000, YEAR).runsOutAge, 69);
    assert.equal(earliestRetirement({ ...p, spendingCents: 10_000_000 }, 0, YEAR), null);
  });
});

describe("retirement: a simulated market", () => {
  it("returns equal to the plan's give the plan's projection", () => {
    const p = plan(50, { retireAge: 60, endAge: 70, contributionCents: 1_000_000, spendingCents: 2_000_000, returnBps: 700, retiredReturnBps: 400 });
    const same = Array.from({ length: 20 }, (_, i) => (i < 10 ? 0.07 : 0.04));
    assert.deepEqual(project(p, 5_000_000, YEAR, same), project(p, 5_000_000, YEAR));
  });
  it("a year's return replaces the plan's", () => {
    const p = plan(50, { retireAge: 60, endAge: 52, returnBps: 700 });
    const rows = project({ ...p, retireAge: 51 }, 10_000_000, YEAR, [0, -0.5]).rows;
    assert.deepEqual(
      rows.map((r) => r.end),
      [10_000_000, 5_000_000],
    );
  });
});

describe("retirement: inputs", () => {
  it("reads rates with up to two decimals", () => {
    assert.equal(parseRateBps("7"), 700);
    assert.equal(parseRateBps("6.5%"), 650);
    assert.equal(parseRateBps(" 2.25 % "), 225);
    assert.equal(parseRateBps("-1.5"), -150);
    assert.equal(parseRateBps("-0"), 0);
    assert.equal(parseRateBps("7."), 700);
    assert.equal(parseRateBps("6.125"), null);
    assert.equal(parseRateBps("abc"), null);
    assert.equal(parseRateBps(""), null);
    for (const bps of [700, 650, 225, -150, 0, 5, 1999]) assert.equal(parseRateBps(rateText(bps)), bps);
    assert.equal(rateText(650), "6.5");
    assert.equal(rateText(-125), "-1.25");
  });
  it("a plan runs past retirement and past today's age", () => {
    assert.equal(planProblem(plan(40), YEAR), null);
    assert.equal(planProblem(plan(96), YEAR), "The plan has to run past today's age.");
    assert.equal(planProblem(plan(10), YEAR), "That birth year makes you 10.");
    assert.equal(planSchema.safeParse(plan(40, { endAge: 65 })).success, false);
    assert.equal(planSchema.safeParse(plan(40, { events: [{ label: "Nothing", cents: 0, age: 50, untilAge: null }] })).success, false);
    assert.equal(planSchema.safeParse(plan(40, { events: [{ label: "Back", cents: 100, age: 50, untilAge: 49 }] })).success, false);
    assert.equal(planSchema.safeParse(plan(40)).success, true);
  });
});

/** The standard normal distribution function, from the error function (Abramowitz & Stegun 7.1.26, error < 2e-7). */
function Phi(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + (x >= 0 ? erf : -erf));
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

describe("retirement: the random numbers", () => {
  it("the same seed gives the same numbers, all in [0, 1), evenly spread", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    const xs = Array.from({ length: 100_000 }, () => a());
    assert.deepEqual(xs.slice(0, 50), Array.from({ length: 50 }, () => b()));
    assert.ok(xs.every((x) => x >= 0 && x < 1));
    assert.ok(Math.abs(mean(xs) - 0.5) < 0.005);
    assert.notDeepEqual(xs.slice(0, 5), Array.from({ length: 5 }, seededRandom(8)));
  });
  it("normal numbers have mean 0 and standard deviation 1", () => {
    const z = normals(seededRandom(1));
    const zs = Array.from({ length: 100_000 }, z);
    assert.ok(Math.abs(mean(zs)) < 0.01);
    assert.ok(Math.abs(sd(zs) - 1) < 0.01);
  });
  it("a year's return averages the plan's return, swings by its ups and downs, and never loses everything", () => {
    assert.equal(yearlyReturn(0.06, 0, 2.5), 0.06);
    const z = normals(seededRandom(2));
    const ys = Array.from({ length: 200_000 }, () => yearlyReturn(0.06, 0.12, z()));
    assert.ok(Math.abs(mean(ys) - 0.06) < 0.002);
    assert.ok(Math.abs(sd(ys) - 0.12) < 0.002);
    assert.ok(ys.every((y) => y > -1));
  });
  it("percentiles fall between neighbours, as PERCENTILE.INC does", () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.equal(percentile(xs, 0.5), 5.5);
    assert.ok(Math.abs(percentile(xs, 0.1) - 1.9) < 1e-12);
    assert.ok(Math.abs(percentile(xs, 0.9) - 9.1) < 1e-12);
    assert.equal(percentile(xs, 0), 1);
    assert.equal(percentile(xs, 1), 10);
    assert.equal(percentile([4], 0.25), 4);
  });
});

describe("retirement: chance of success", () => {
  const busy = plan(55, {
    retireAge: 62,
    endAge: 90,
    contributionCents: 2_000_000,
    spendingCents: 4_500_000,
    returnBps: 650,
    retiredReturnBps: 450,
    inflationBps: 275,
    incomes: [
      { label: "Social Security", cents: 2_400_000, fromAge: 67, inflates: true },
      { label: "Pension", cents: 600_000, fromAge: 62, inflates: false },
    ],
    events: [{ label: "Roof", cents: -3_000_000, age: 70, untilAge: null }],
  });
  it("with no ups and downs every market is the plain projection, to the last bit", () => {
    for (const spendingCents of [4_500_000, 9_000_000]) {
      const p = { ...busy, spendingCents };
      const flat = project(p, 40_000_000, YEAR);
      const sim = simulate(p, 40_000_000, YEAR, 3, 50);
      assert.equal(sim.years.length, flat.rows.length);
      sim.years.forEach((y, k) => {
        const end = flat.rows[k].end;
        assert.deepEqual([y.age, y.p10, y.p25, y.p50, y.p75, y.p90], [flat.rows[k].age, end, end, end, end, end]);
      });
      assert.equal(sim.lastsShare, flat.runsOutAge === null ? 1 : 0);
      assert.equal(sim.shortByAgeOneInTen, flat.runsOutAge);
      assert.equal(sim.shortByThen, flat.runsOutAge === null ? 0 : 50);
    }
    // Both cases happen: one lasts, the other doesn't.
    assert.equal(project(busy, 40_000_000, YEAR).runsOutAge, null);
    assert.notEqual(project({ ...busy, spendingCents: 9_000_000 }, 40_000_000, YEAR).runsOutAge, null);
  });
  it("the same seed gives the same answer; another seed, other markets", () => {
    const p = { ...busy, volatilityBps: 1500, retiredVolatilityBps: 900 };
    assert.deepEqual(simulate(p, 40_000_000, YEAR, 11, 500), simulate(p, 40_000_000, YEAR, 11, 500));
    assert.notDeepEqual(simulate(p, 40_000_000, YEAR, 11, 500).years, simulate(p, 40_000_000, YEAR, 12, 500).years);
  });
  it("plans run with the same seed meet the same markets: spending more never does better in any of them", () => {
    const p = { ...busy, volatilityBps: 1500, retiredVolatilityBps: 1000 };
    const less = simulate(p, 40_000_000, YEAR, 21, 2000);
    const more = simulate({ ...p, spendingCents: 5_500_000 }, 40_000_000, YEAR, 21, 2000);
    assert.ok(more.lastsShare < less.lastsShare);
    more.years.forEach((y, k) => {
      for (const b of ["p10", "p25", "p50", "p75", "p90"] as const) assert.ok(y[b] <= less.years[k][b] + 1e-6, `${y.age} ${b}`);
    });
    // A plan that ends later meets the same first years: up to retirement nothing differs.
    const longer = simulate({ ...p, endAge: 95 }, 40_000_000, YEAR, 21, 2000);
    assert.deepEqual(longer.years.slice(0, 7), less.years.slice(0, 7));
  });
  it("one year, worked by hand: $100,000 at 5% ± 20%, $95,000 spent, lasts when 1 + return ≥ 0.95: 66.85% of the time", () => {
    const p = plan(65, { endAge: 66, spendingCents: 9_500_000, retiredReturnBps: 500, retiredVolatilityBps: 2000 });
    const s2 = Math.log(1 + 0.04 / 1.05 ** 2);
    const mu = Math.log(1.05) - s2 / 2;
    const chance = 1 - Phi((Math.log(0.95) - mu) / Math.sqrt(s2));
    assert.ok(Math.abs(chance - 0.6685) < 0.0001);
    const sim = simulate(p, 10_000_000, YEAR, 1, 20_000);
    assert.ok(Math.abs(sim.lastsShare - chance) < 0.01, `${sim.lastsShare} vs ${chance}`);
    assert.equal(sim.shortByAgeOneInTen, 65);
    assert.equal(sim.shortByThen, 20_000 - Math.round(sim.lastsShare * 20_000));
  });
  it("ten years at 6% ± 15%: the middle market is $162,183, 1 in 10 is below $91,659 and 1 in 10 above $286,967", () => {
    const p = plan(40, { retireAge: 50, endAge: 51, returnBps: 600, volatilityBps: 1500 });
    const s2 = Math.log(1 + 0.0225 / 1.06 ** 2);
    const mu = Math.log(1.06) - s2 / 2;
    const z90 = 1.2815515655446004; // the 90th percentile of the standard normal
    const at = (z: number) => 10_000_000 * Math.exp(10 * mu + z * Math.sqrt(10 * s2));
    assert.deepEqual([at(0), at(-z90), at(z90)].map(Math.round), [16_218_278, 9_165_944, 28_696_720]);
    const y10 = simulate(p, 10_000_000, YEAR, 5, 20_000).years[9];
    assert.equal(y10.age, 49);
    assert.ok(Math.abs(y10.p50 / at(0) - 1) < 0.02, `median ${y10.p50}`);
    assert.ok(Math.abs(y10.p10 / at(-z90) - 1) < 0.025, `p10 ${y10.p10}`);
    assert.ok(Math.abs(y10.p90 / at(z90) - 1) < 0.025, `p90 ${y10.p90}`);
  });
  it("plans saved before ups and downs get the defaults", () => {
    const old: Partial<RetirementPlan> = plan(40);
    delete old.volatilityBps;
    delete old.retiredVolatilityBps;
    assert.equal("volatilityBps" in old, false);
    assert.deepEqual(withDefaults(old as RetirementPlan), { ...plan(40), volatilityBps: 1200, retiredVolatilityBps: 800 });
    assert.equal(withDefaults(plan(40, { volatilityBps: 0 })).volatilityBps, 0);
  });
});
