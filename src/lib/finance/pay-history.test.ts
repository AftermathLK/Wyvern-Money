import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import { emptyFigures, type PaystubEarning, type PaystubField, type PaystubFigures } from "@/lib/import/paystub";
import { bonusYears, formatRate, payHistory, payKind, payRates, payYears, rateRuns, type PayStub } from "./pay-history";

// Every stub here is made up: invented employers and amounts.

const earning = (label: string, o: Partial<PaystubEarning> = {}): PaystubEarning => ({ label, hours: null, rate: null, cents: null, ytd: null, untaxed: false, ...o });

type Figures = Partial<Record<PaystubField, [current: number | null, ytd?: number | null]>>;
let n = 0;
function stub(payDate: ISODate, f: Figures, earnings: PaystubEarning[] = [], employer = "Blue Heron Widgets"): PayStub {
  const figures: PaystubFigures = emptyFigures();
  for (const [k, [current, ytd]] of Object.entries(f) as [PaystubField, [number | null, number | null | undefined]][]) figures[k] = { current, ytd: ytd ?? null };
  return { id: `s${++n}`, employer, payDate, figures, earnings };
}
/** Biweekly stubs of one year at an hourly rate: 80 hours, year to date printed. */
function hourlyYear(first: ISODate, count: number, rate: string, extra: (i: number) => PaystubEarning[] = () => []): PayStub[] {
  let gross = 0;
  return Array.from({ length: count }, (_, i) => {
    const pay = Math.round(Number(rate) * 8000);
    const lines = [earning("REGULAR", { hours: "80.00", rate, cents: pay, ytd: pay * (i + 1) }), ...extra(i)];
    const now = lines.reduce((s, e) => s + (e.cents ?? 0), 0);
    gross += now;
    return stub(addDays(first, i * 14), { gross: [now, gross], net: [Math.round(now * 0.7)] }, lines);
  });
}

describe("what a line of pay is", () => {
  test("by its name", () => {
    const cases: [string, ReturnType<typeof payKind>][] = [
      ["REGULAR", "regular"],
      ["Salary", "regular"],
      ["HOLIDAY", "regular"],
      ["VACATION TAKEN", "regular"],
      ["PTO", "regular"],
      ["Paid Time Off", "regular"],
      ["Bereavement", "regular"],
      ["Overtime 1.5", "extra"],
      ["O/T", "extra"],
      ["ON CALL", "extra"],
      ["Shift Differential", "extra"],
      ["Holiday Worked", "extra"],
      ["Annual Bonus", "bonus"],
      ["Holiday Bonus", "bonus"],
      ["SALES INC", "bonus"],
      ["Commission", "bonus"],
      ["Stipend", "bonus"],
      ["PTO Payout", "other"],
      ["Severance Pay", "other"],
      ["Retro Pay", "other"],
      ["Something Else", "other"],
      ["GROUP LIFE", "notPay"],
      ["EMPLOYER HSA", "notPay"],
      ["Mileage", "notPay"],
    ];
    for (const [label, want] of cases) assert.equal(payKind({ label, untaxed: false }), want, label);
    assert.equal(payKind({ label: "Bonus", untaxed: true }), "notPay");
  });
});

describe("a year's pay", () => {
  test("what isn't pay comes out of gross, the rest is told apart, and take-home is what's left", () => {
    const [y] = payYears(
      [
        stub(
          "2026-03-06",
          {
            gross: [0, 1_215_000],
            net: [5_000, 797_000],
            federal: [null, 150_000],
            socialSecurity: [null, 60_000],
            medicare: [null, 15_000],
            retirement: [null, 100_000],
            roth: [null, 20_000],
            medical: [null, 30_000],
            hsa: [null, 10_000],
            afterTax: [null, 18_000],
            imputed: [null, 5_000],
            employerHsa: [null, 10_000],
          },
          [
            earning("REGULAR", { ytd: 1_000_000 }),
            earning("On Call", { ytd: 50_000 }),
            earning("Bonus", { ytd: 140_000 }),
            earning("Retro Pay", { ytd: 10_000 }),
            earning("Group Life", { ytd: 5_000 }),
            earning("ER HSA", { ytd: 10_000 }),
          ],
        ),
      ],
      "2026-12-11",
    );
    assert.equal(y.earned, 1_200_000);
    assert.deepEqual([y.regular, y.extra, y.bonus, y.other, y.unlisted], [1_000_000, 50_000, 140_000, 10_000, 0]);
    assert.deepEqual([y.taxes, y.retirement, y.benefits, y.deductions, y.takeHome], [225_000, 120_000, 40_000, 18_000, 797_000]);
    assert.deepEqual(y.lines.map((l) => [l.label, l.kind]), [
      ["REGULAR", "regular"],
      ["On Call", "extra"],
      ["Bonus", "bonus"],
      ["Retro Pay", "other"],
      ["ER HSA", "notPay"],
      ["Group Life", "notPay"],
    ]);
  });

  test("reimbursements leave gross only when it counts them", () => {
    const of = (gross: number, net: number) => payYears([stub("2026-03-06", { gross: [gross, gross], net: [net, net], untaxed: [20_000, 20_000], federal: [10_000, 10_000] })], "2026-12-11")[0].earned;
    assert.equal(of(120_000, 110_000), 100_000); // in gross
    assert.equal(of(100_000, 110_000), 100_000); // paid on top
  });

  test("the last year to date counts stubs that aren't here; later stubs without one add up; a missing one is named", () => {
    const [y] = payYears(
      [
        stub("2025-11-07", { gross: [100_000, 2_200_000], net: [70_000] }, [earning("Regular", { cents: 100_000, ytd: 2_100_000 }), earning("Bonus", { ytd: 100_000 })]),
        stub("2025-12-05", { gross: [100_000], net: [70_000] }, [earning("Regular", { cents: 100_000 })]),
        stub("2025-12-19", { gross: [100_000], net: [70_000] }),
      ],
      "2026-12-11",
    );
    assert.equal(y.earned, 2_400_000);
    assert.deepEqual([y.regular, y.bonus, y.unlisted], [2_200_000, 100_000, 100_000]);
    assert.deepEqual([y.since, y.through, y.partial], ["2025-11-07", "2025-12-19", false]);
  });

  test("the change compares whole years, or a year so far with the same time last year", () => {
    const stubs = [...hourlyYear("2024-10-04", 7, "25.00"), ...hourlyYear("2025-01-10", 26, "30.00"), ...hourlyYear("2026-01-09", 10, "33.00")];
    const [now, last, first] = payYears(stubs, "2026-06-01");
    // 2026's tenth check is May 15; ten checks of 2025 were paid by May 16.
    assert.deepEqual([now.year, now.partial, now.changeBps, now.changeFrom], [2026, true, 1_000, "same time"]);
    assert.deepEqual([last.year, last.partial, last.changeBps], [2025, false, null]); // 2024 began in October
    assert.deepEqual([first.year, first.since, first.changeBps], [2024, "2024-10-04", null]);
    assert.deepEqual(payYears([...hourlyYear("2024-01-12", 25, "20.00"), ...hourlyYear("2025-01-10", 26, "25.00")], "2026-06-01")[0].changeBps, 3_000);
  });

  test("two employers in a year add up; one renamed isn't counted twice", () => {
    const a = hourlyYear("2025-01-10", 10, "30.00");
    const b = hourlyYear("2025-06-06", 15, "40.00").map((s) => ({ ...s, employer: "Otter Labs" }));
    assert.equal(payYears([...a, ...b], "2026-06-01")[0].earned, 10 * 240_000 + 15 * 320_000);
    const renamed = hourlyYear("2025-01-10", 26, "30.00").map((s, i) => ({ ...s, employer: i < 8 ? "Blue Heron Widgets" : "Riverside Supply" }));
    assert.equal(payYears(renamed, "2026-06-01")[0].earned, 26 * 240_000);
    assert.deepEqual(payRates(renamed, "2026-01-05").map((r) => r.employer), ["Riverside Supply"]);
  });

  test("two checks on one day both count, whichever was added first", () => {
    const regular = stub("2024-06-14", { gross: [100_000, 100_000], net: [70_000], retirement: [10_000, 10_000] });
    const bonus = stub("2024-06-14", { gross: [50_000, 150_000], net: [35_000], retirement: [5_000, 15_000] });
    for (const order of [[regular, bonus], [bonus, regular]]) {
      const [y] = payHistory(order, "2026-12-11").years;
      assert.deepEqual([y.earned, y.retirement], [150_000, 15_000]);
    }
  });

  test("a second copy of a stub counts once", () => {
    const noYtd = [stub("2026-03-06", { gross: [100_000], net: [70_000] }), stub("2026-03-06", { gross: [100_000], net: [70_000] }, [earning("Regular", { cents: 100_000 })])];
    const h = payHistory(noYtd, "2026-12-11");
    assert.deepEqual([h.stubs, h.withoutLines, h.years[0].earned, h.years[0].regular], [1, 0, 100_000, 100_000]);
  });
});

describe("raises", () => {
  test("each rate with its first check, and a year at 40 hours a week", () => {
    const [r] = payRates([...hourlyYear("2025-01-10", 26, "30.00"), ...hourlyYear("2026-01-09", 5, "31.50")], "2026-03-20");
    assert.deepEqual(
      r.steps.map((s) => [s.rate, s.from, s.changeBps, s.checks]),
      [
        ["30.00", "2025-01-10", null, 26],
        ["31.50", "2026-01-09", 500, 5],
      ],
    );
    assert.deepEqual([r.unit, r.yearCents, r.checksPerYear, r.current], ["hour", 6_552_000, 26, true]);
    assert.equal(payRates(hourlyYear("2025-01-10", 26, "30.00"), "2026-12-11")[0].current, false);
  });

  test("a check with both rates in it is the raise's first; an odd one is set aside; the latest counts at once", () => {
    const at = (...rates: string[]) => rateRuns(rates.map((rate, i) => ({ date: addDays("2026-01-02", i * 14), rate })), "hour").map((r) => [r.rate, r.from, r.checks]);
    assert.deepEqual(at("20.00", "20.00", "20.70", "21.00", "21.00"), [
      ["20.00", "2026-01-02", 2],
      ["21.00", "2026-01-30", 3],
    ]);
    assert.deepEqual(at("20.00", "20.00", "35.00", "20.00", "20.00"), [["20.00", "2026-01-02", 4]]);
    assert.deepEqual(at("20.00", "20.00", "21.00"), [
      ["20.00", "2026-01-02", 2],
      ["21.00", "2026-01-30", 1],
    ]);
    assert.deepEqual(at("20.00"), [["20.00", "2026-01-02", 1]]);
  });

  test("the hours worked give the rate, not time off or overtime paid at another", () => {
    const s = stub("2026-03-06", { gross: [100_000] }, [
      earning("Holiday", { hours: "8.00", rate: "45.00", cents: 36_000 }),
      earning("Overtime", { hours: "90.00", rate: "60.00", cents: 540_000 }),
      earning("Regular", { hours: "4.00", rate: "30.00", cents: 12_000 }),
    ]);
    assert.equal(payRates([s], "2026-03-20")[0].steps[0].rate, "30.00");
  });

  test("a salary goes by its checks that repeat, time off included", () => {
    const salary = (d: ISODate, cents: number, off = 0) => stub(d, { gross: [cents] }, [earning("Salary", { cents: cents - off }), ...(off ? [earning("Vacation", { cents: off })] : [])]);
    const stubs = ["01-15", "01-31", "02-15", "02-28", "03-15", "03-31"].map((d, i) => salary(`2026-${d}`, [90_000, 300_000, 300_000, 300_000, 315_000, 315_000][i], i === 2 ? 40_000 : 0));
    const [r] = payRates(stubs, "2026-04-10");
    assert.equal(r.unit, "check");
    assert.deepEqual(r.steps.map((s) => [s.rate, s.from, s.changeBps]), [
      ["3000.00", "2026-01-31", null],
      ["3150.00", "2026-03-15", 500],
    ]);
    assert.deepEqual([r.checksPerYear, r.yearCents], [24, 7_560_000]);
  });

  test("a salary on the 1st and the 15th is 24 checks a year, though most gaps are 14 days", () => {
    const dates = ["2026-01-30", "2026-02-13", "2026-02-27", "2026-03-13", "2026-04-01", "2026-04-15", "2026-05-01"];
    const [r] = payRates(dates.map((d) => stub(d, { gross: [300_000] }, [earning("Salary", { cents: 300_000 })])), "2026-05-10");
    assert.deepEqual([r.checksPerYear, r.yearCents], [24, 7_200_000]);
  });

  test("nothing without earnings lines; a rate keeps the decimals it has", () => {
    assert.deepEqual(payRates([stub("2026-03-06", { gross: [100_000] })], "2026-03-20"), []);
    assert.deepEqual([formatRate("30.5", "USD"), formatRate("31.2575", "USD"), formatRate("31.2500", "USD")], ["$30.50", "$31.2575", "$31.25"]);
  });
});

describe("bonuses", () => {
  test("by year, with the checks that paid them and what the year to date counts besides", () => {
    const years = bonusYears([
      stub("2025-02-14", { gross: [300_000] }, [earning("Team Incentive", { cents: 90_000, ytd: 90_000 })]),
      stub("2025-02-28", { gross: [300_000] }, [earning("TEAM INCENTIVE", { cents: 10_000, ytd: 100_000 }), earning("Spot Award", { ytd: 5_000 })]),
      stub("2025-04-25", { gross: [300_000] }, [earning("TEAM INCENTIVE", { ytd: 100_000 }), earning("Regular", { cents: 300_000 })]),
      stub("2026-02-13", { gross: [300_000] }, [earning("TEAM INCENTIVE", { cents: 120_000, ytd: 120_000 })]),
    ]);
    assert.deepEqual(years.map((y) => [y.year, y.cents]), [
      [2026, 120_000],
      [2025, 105_000],
    ]);
    const [inc, award] = years[1].lines;
    assert.deepEqual([inc.label, inc.cents, inc.elsewhere], ["TEAM INCENTIVE", 100_000, 0]);
    assert.deepEqual(inc.paid, [
      { date: "2025-02-14", cents: 90_000 },
      { date: "2025-02-28", cents: 10_000 },
    ]);
    assert.deepEqual([award.label, award.cents, award.paid, award.elsewhere], ["Spot Award", 5_000, [], 5_000]);
  });
});
