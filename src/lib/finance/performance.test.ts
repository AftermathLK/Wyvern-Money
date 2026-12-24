import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { compareWithIndex } from "@/lib/finance/benchmarks";
import {
  accountPerformance,
  classifyActivity,
  combinePerformance,
  marketMove,
  modifiedDietzBps,
  parsePerformancePeriod,
  periodStartDate,
  returnStart,
  shiftMonths,
  thinOut,
  type AccountHistory,
  type AccountPerformance,
  type ActivityRow,
  type HoldingStep,
} from "@/lib/finance/performance";

const act = (over: Partial<ActivityRow>): ActivityRow => ({
  date: "2026-01-02",
  amountCents: 0,
  isTransfer: false,
  providerCategory: null,
  description: null,
  ...over,
});

const step = (date: string, prevDate: string, prevQuantity: string, quantity: string, prevValueCents: number, valueCents: number, key = "X"): HoldingStep => ({
  key,
  group: key,
  date,
  prevDate,
  quantity,
  prevQuantity,
  valueCents,
  prevValueCents,
});

const total = (p: Pick<AccountPerformance, "startCents" | "openedCents" | "addedCents" | "growthCents">) =>
  p.startCents + p.openedCents + p.addedCents + p.growthCents;

describe("periods", () => {
  test("months shift on the same day, clamped to the month", () => {
    assert.equal(shiftMonths("2026-03-31", -1), "2026-02-28");
    assert.equal(shiftMonths("2024-03-31", -1), "2024-02-29");
    assert.equal(shiftMonths("2026-12-06", -12), "2025-12-06");
  });

  test("each period starts at the close of the day before it", () => {
    assert.equal(periodStartDate("1m", "2026-12-06", null), "2026-11-06");
    assert.equal(periodStartDate("3m", "2026-12-06", null), "2026-09-06");
    assert.equal(periodStartDate("ytd", "2026-12-06", null), "2025-12-31");
    assert.equal(periodStartDate("1y", "2026-12-06", null), "2025-12-06");
    assert.equal(periodStartDate("all", "2026-12-06", "2026-12-04"), "2026-12-04");
    // Nothing recorded yet, or only today: a year back.
    assert.equal(periodStartDate("all", "2026-12-06", null), "2025-12-06");
    assert.equal(periodStartDate("all", "2026-12-06", "2026-12-06"), "2025-12-06");
  });

  test("unknown periods fall back to one year", () => {
    assert.equal(parsePerformancePeriod("ytd"), "ytd");
    assert.equal(parsePerformancePeriod("5y"), "1y");
    assert.equal(parsePerformancePeriod(undefined), "1y");
  });
});

describe("classifyActivity", () => {
  const type = (t: string, amountCents: number) => classifyActivity(act({ providerCategory: `investment:${t}`, amountCents }));

  test("a linked transfer always moves money", () => {
    assert.equal(classifyActivity(act({ isTransfer: true, providerCategory: "investment:dividend", amountCents: 500 })), "flow");
  });

  test("brokerage activity types", () => {
    assert.equal(type("contribution", 50_000), "flow");
    assert.equal(type("withdrawal", -10_000), "flow");
    assert.equal(type("transfer", -10_000), "flow");
    assert.equal(type("crypto_send", -10_000), "flow");
    assert.equal(type("dividend", 1_200), "income");
    assert.equal(type("dividendreinvest", 1_200), "income");
    assert.equal(type("dividend reinvestment", 1_200), "income");
    // Negative, a reinvestment row is the purchase, not a dividend taken back.
    assert.equal(type("dividend reinvestment", -1_200), "other");
    assert.equal(type("interest", 30), "income");
    assert.equal(type("capital_gain", 900), "income");
    assert.equal(type("long-term capital gain", 900), "income");
    assert.equal(type("capgain", 900), "income");
    assert.equal(type("fee", -250), "fee");
    // The purchase side of a reinvested dividend is a trade.
    assert.equal(type("reinvestofincome", -1_200), "other");
    assert.equal(type("rei", -1_200), "other");
    assert.equal(type("buy", -50_000), "other");
    assert.equal(type("sell", 50_000), "other");
    assert.equal(type("adjustment", 100), "other");
  });

  test("descriptions decide without a type", () => {
    const text = (description: string, amountCents: number) => classifyActivity(act({ description, amountCents }));
    assert.equal(text("DIVIDEND RECEIVED VTI", 3_100), "income");
    assert.equal(text("Interest paid", 12), "income");
    assert.equal(text("DIVIDEND REINVESTMENT VTI", -3_100), "other");
    assert.equal(text("Annual account fee", -2_500), "fee");
    assert.equal(text("CONTRIBUTION FROM CHECKING", 75_000), "flow");
    assert.equal(text("Payroll deposit", 40_000), "flow");
    assert.equal(text("BOUGHT 3 VTI", -95_000), "other");
  });
});

describe("marketMove", () => {
  test("unchanged shares: the whole value change", () => {
    assert.equal(marketMove({ prevQuantity: "10", quantity: "10.000000", prevValueCents: 100_000, valueCents: 101_000 }), 1_000);
  });

  test("shares bought that day are money, not growth", () => {
    // 10 shares at $101 → 15 shares at $101: no price move.
    assert.equal(marketMove({ prevQuantity: "10", quantity: "15", prevValueCents: 101_000, valueCents: 151_500 }), 0);
    // 10 at $100 → 15 at $102: the 10 held rose $2 each.
    assert.equal(marketMove({ prevQuantity: "10", quantity: "15", prevValueCents: 100_000, valueCents: 153_000 }), 2_000);
  });

  test("a split keeps its value change as the price move", () => {
    assert.equal(marketMove({ prevQuantity: "10", quantity: "20", prevValueCents: 100_000, valueCents: 100_400 }), 400);
    assert.equal(marketMove({ prevQuantity: "100", quantity: "10", prevValueCents: 50_000, valueCents: 49_800 }), -200);
  });

  test("sold out or flipped sign: no move", () => {
    assert.equal(marketMove({ prevQuantity: "10", quantity: "0", prevValueCents: 100_000, valueCents: 0 }), 0);
    assert.equal(marketMove({ prevQuantity: "-2", quantity: "3", prevValueCents: -1_000, valueCents: 1_500 }), 0);
  });
});

describe("accountPerformance", () => {
  // Jan 1: 10 shares at $100. Jan 2: $101. Jan 3: $505 transferred in buys 5 shares at $101.
  // Jan 4: $102 and a $10 dividend lands in cash. Jan 5: a $5 fee.
  const brokerage: AccountHistory = {
    id: "a",
    firstDate: "2025-06-01",
    hasHoldings: true,
    balances: [
      { date: "2026-01-01", cents: 100_000 },
      { date: "2026-01-02", cents: 101_000 },
      { date: "2026-01-03", cents: 151_500 },
      { date: "2026-01-04", cents: 154_000 },
      { date: "2026-01-05", cents: 153_500 },
    ],
    steps: [
      step("2026-01-02", "2026-01-01", "10", "10", 100_000, 101_000),
      step("2026-01-03", "2026-01-02", "10", "15", 101_000, 151_500),
      step("2026-01-04", "2026-01-03", "15", "15", 151_500, 153_000),
    ],
    activity: [
      act({ date: "2026-01-03", amountCents: 50_500, isTransfer: true, description: "Transfer from checking" }),
      act({ date: "2026-01-03", amountCents: -50_500, providerCategory: "investment:buy" }),
      act({ date: "2026-01-04", amountCents: 1_000, providerCategory: "investment:dividend" }),
      act({ date: "2026-01-05", amountCents: -500, providerCategory: "investment:fee" }),
    ],
  };

  test("holdings: price moves, dividends and fees are growth; the rest is money added", () => {
    const p = accountPerformance(brokerage, "2026-01-01", "2026-01-05");
    assert.equal(p.method, "holdings");
    assert.equal(p.startCents, 100_000);
    assert.equal(p.openedCents, 0);
    assert.equal(p.addedCents, 50_500);
    assert.equal(p.growthCents, 3_000); // 1,000 + 1,500 price, + 1,000 dividend, − 500 fee
    assert.equal(p.incomeCents, 1_000);
    assert.equal(p.feesCents, -500);
    assert.equal(p.endCents, 153_500);
    assert.equal(total(p), p.endCents);
    assert.deepEqual(p.days.get("2026-01-03"), { added: 50_500, growth: 0 });
    assert.equal(p.bySecurity.get("X"), 2_500);
    // 3,000 × 4 days / (100,000 × 4 + 50,500 × 2) = 2.395%
    assert.equal(p.returnBps, 240);
  });

  test("holdings: a deposit the feed never reported is still money added", () => {
    const p = accountPerformance({ ...brokerage, activity: brokerage.activity.filter((a) => !a.isTransfer) }, "2026-01-01", "2026-01-05");
    assert.equal(p.addedCents, 50_500);
    assert.equal(p.growthCents, 3_000);
  });

  test("balance only: money added comes from the activity, everything else is growth", () => {
    const p = accountPerformance({ ...brokerage, hasHoldings: false, steps: [] }, "2026-01-01", "2026-01-05");
    assert.equal(p.method, "balance");
    assert.equal(p.addedCents, 50_500);
    assert.equal(p.growthCents, 3_000);
    assert.equal(total(p), p.endCents);
    // Without the transfer the deposit can only read as growth.
    const blind = accountPerformance({ ...brokerage, hasHoldings: false, steps: [], activity: [] }, "2026-01-01", "2026-01-05");
    assert.equal(blind.addedCents, 0);
    assert.equal(blind.growthCents, 53_500);
  });

  test("an account first recorded inside the period comes in as newly tracked", () => {
    const p = accountPerformance(
      {
        id: "b",
        firstDate: "2026-01-03",
        hasHoldings: true,
        balances: [
          { date: "2026-01-03", cents: 20_000 },
          { date: "2026-01-05", cents: 20_400 },
        ],
        steps: [
          // The first day's row can't be a move: tracking began then.
          step("2026-01-03", "2026-01-02", "5", "5", 19_000, 20_000),
          step("2026-01-05", "2026-01-04", "5", "5", 20_000, 20_400),
        ],
        activity: [act({ date: "2026-01-03", amountCents: 20_000, isTransfer: true })],
      },
      "2026-01-01",
      "2026-01-05",
    );
    assert.equal(p.startCents, 0);
    assert.equal(p.openedCents, 20_000);
    assert.equal(p.addedCents, 0);
    assert.equal(p.growthCents, 400);
    assert.equal(total(p), p.endCents);
    assert.deepEqual(p.days.get("2026-01-03"), { added: 20_000, growth: 0 });
    // Measured from its first day: 400 on 20,000 over Jan 3-5 = 2% (not 400 × 4 / (20,000 × 2) = 4%, the
    // same money averaged over the whole period).
    assert.equal(p.returnBps, 200);
  });

  test("a holding back after a long gap reads no move across it", () => {
    const p = accountPerformance(
      {
        id: "c",
        firstDate: "2025-01-01",
        hasHoldings: true,
        balances: [
          { date: "2026-01-01", cents: 10_000 },
          { date: "2026-01-20", cents: 15_000 },
        ],
        steps: [step("2026-01-20", "2026-01-05", "1", "1", 10_000, 15_000)],
        activity: [],
      },
      "2026-01-01",
      "2026-01-31",
    );
    assert.equal(p.growthCents, 0);
    assert.equal(p.addedCents, 5_000);
  });

  describe("a dividend the feed reports twice", () => {
    // Jan 1: 10 shares at $100. Jan 2: a $10 dividend buys 0.1 share at $100; the feed reports the
    // payment as a dividend and again as its reinvestment (same day, same amount), then the purchase.
    const reinvested: AccountHistory = {
      id: "r",
      firstDate: "2025-06-01",
      hasHoldings: true,
      balances: [
        { date: "2026-01-01", cents: 100_000 },
        { date: "2026-01-02", cents: 101_000 },
      ],
      steps: [step("2026-01-02", "2026-01-01", "10", "10.1", 100_000, 101_000)],
      activity: [
        act({ date: "2026-01-02", amountCents: 1_000, providerCategory: "investment:dividend" }),
        act({ date: "2026-01-02", amountCents: 1_000, providerCategory: "investment:dividendreinvest" }),
        act({ date: "2026-01-02", amountCents: -1_000, providerCategory: "investment:reinvestofincome" }),
      ],
    };

    test("holdings: counted once, so nothing reads as money taken out", () => {
      const p = accountPerformance(reinvested, "2026-01-01", "2026-01-05");
      assert.equal(p.incomeCents, 1_000);
      assert.equal(p.growthCents, 1_000);
      assert.equal(p.addedCents, 0);
      assert.equal(total(p), p.endCents);
      // 1,000 × 4 / (100,000 × 4) = 1%
      assert.equal(p.returnBps, 100);
    });

    test("balance only: counted once in income", () => {
      const p = accountPerformance({ ...reinvested, hasHoldings: false, steps: [] }, "2026-01-01", "2026-01-05");
      assert.equal(p.incomeCents, 1_000);
      assert.equal(p.growthCents, 1_000);
      assert.equal(p.addedCents, 0);
      assert.equal(total(p), p.endCents);
    });

    test("a reinvestment row alone is still the dividend", () => {
      const p = accountPerformance({ ...reinvested, activity: reinvested.activity.slice(1) }, "2026-01-01", "2026-01-05");
      assert.equal(p.incomeCents, 1_000);
      assert.equal(p.growthCents, 1_000);
      assert.equal(p.addedCents, 0);
    });

    test("the same amount on another day, or another amount that day, still counts", () => {
      const p = accountPerformance(
        {
          ...reinvested,
          balances: [
            { date: "2026-01-01", cents: 100_000 },
            { date: "2026-01-02", cents: 101_700 },
            { date: "2026-01-03", cents: 102_700 },
          ],
          activity: [
            ...reinvested.activity,
            act({ date: "2026-01-02", amountCents: 700, providerCategory: "investment:interest" }),
            act({ date: "2026-01-03", amountCents: 1_000, providerCategory: "investment:dividend" }),
          ],
        },
        "2026-01-01",
        "2026-01-05",
      );
      assert.equal(p.incomeCents, 2_700);
      assert.equal(p.growthCents, 2_700);
      assert.equal(p.addedCents, 0);
      assert.equal(total(p), p.endCents);
    });
  });

  test("nothing recorded by the end of the period: all zero", () => {
    const p = accountPerformance({ ...brokerage, firstDate: "2026-02-01", balances: [{ date: "2026-02-01", cents: 5 }] }, "2026-01-01", "2026-01-05");
    assert.equal(p.trackedFrom, "2026-02-01");
    assert.equal(p.endCents, 0);
    assert.equal(p.returnBps, null);
  });
});

describe("combinePerformance", () => {
  test("accounts add up and the series ends at the end value", () => {
    const a = accountPerformance(
      {
        id: "a",
        firstDate: "2025-01-01",
        hasHoldings: false,
        balances: [
          { date: "2026-01-01", cents: 100_000 },
          { date: "2026-01-04", cents: 103_000 },
        ],
        steps: [],
        activity: [],
      },
      "2026-01-01",
      "2026-01-05",
    );
    const b = accountPerformance(
      {
        id: "b",
        firstDate: "2026-01-03",
        hasHoldings: false,
        balances: [{ date: "2026-01-03", cents: 50_000 }],
        steps: [],
        activity: [],
      },
      "2026-01-01",
      "2026-01-05",
    );
    const p = combinePerformance([a, b], "2026-01-01", "2026-01-05");
    assert.equal(p.trackedFrom, "2025-01-01");
    assert.equal(p.startCents, 100_000);
    assert.equal(p.openedCents, 50_000);
    assert.equal(p.growthCents, 3_000);
    assert.equal(p.endCents, 153_000);
    assert.equal(total(p), p.endCents);
    assert.equal(p.series.length, 5);
    assert.deepEqual(p.series[0], { date: "2026-01-01", valueCents: 100_000, investedCents: 100_000 });
    assert.deepEqual(p.series[2], { date: "2026-01-03", valueCents: 150_000, investedCents: 150_000 });
    assert.deepEqual(p.series.at(-1), { date: "2026-01-05", valueCents: 153_000, investedCents: 150_000 });
    assert.equal(p.annualizedBps, null);
  });

  test("tracking that starts mid-period starts the series there", () => {
    const b = accountPerformance(
      { id: "b", firstDate: "2026-01-03", hasHoldings: false, balances: [{ date: "2026-01-03", cents: 50_000 }], steps: [], activity: [] },
      "2026-01-01",
      "2026-01-05",
    );
    const p = combinePerformance([b], "2026-01-01", "2026-01-05");
    assert.equal(p.trackedFrom, "2026-01-03");
    assert.equal(p.series[0].date, "2026-01-03");
    assert.equal(p.series.length, 3);
  });

  test("annualized only once a year is tracked", () => {
    const a = accountPerformance(
      {
        id: "a",
        firstDate: "2025-01-01",
        hasHoldings: false,
        balances: [
          { date: "2025-01-01", cents: 100_000 },
          { date: "2026-02-05", cents: 110_000 },
        ],
        steps: [],
        activity: [],
      },
      "2025-01-01",
      "2026-02-05",
    );
    const p = combinePerformance([a], "2025-01-01", "2026-02-05");
    assert.equal(p.returnBps, 1_000);
    // 1.10 ^ (365 / 400) − 1 = 9.09%
    assert.equal(p.annualizedBps, 909);
  });

  test("money that arrives late in the period is measured from its first day", () => {
    // Tracking began 10 days before the end of the one-year period, and the value fell 2%.
    const opened = (from: string) =>
      accountPerformance(
        {
          id: "late",
          firstDate: "2030-03-05",
          hasHoldings: false,
          balances: [
            { date: "2030-03-05", cents: 100_000 },
            { date: "2030-03-15", cents: 98_000 },
          ],
          steps: [],
          activity: [],
        },
        from,
        "2030-03-15",
      );
    const year = combinePerformance([opened("2029-03-15")], "2029-03-15", "2030-03-15");
    assert.equal(year.startCents, 0);
    assert.equal(year.openedCents, 100_000);
    assert.equal(year.growthCents, -2_000);
    // −2,000 / 100,000 = −2%; averaged over the year it would read −2,000 × 365 / (100,000 × 10) = −73%.
    assert.equal(year.returnBps, -200);
    assert.equal(year.annualizedBps, null);
    // The same as a period that begins on its first day, where the money is the start value.
    const since = combinePerformance([opened("2030-03-05")], "2030-03-05", "2030-03-15");
    assert.equal(since.startCents, 100_000);
    assert.equal(since.returnBps, year.returnBps);
    assert.equal(opened("2029-03-15").returnBps, -200);
  });

  test("an account at $0 that is funded later is drawn to the period's end", () => {
    const a = accountPerformance(
      {
        id: "a",
        firstDate: "2025-01-01",
        hasHoldings: false,
        balances: [
          { date: "2025-01-01", cents: 0 },
          { date: "2025-06-02", cents: 5_000_000 },
          { date: "2025-11-01", cents: 5_500_000 },
        ],
        steps: [],
        activity: [act({ date: "2025-06-02", amountCents: 5_000_000, isTransfer: true })],
      },
      "2025-01-01",
      "2025-11-05",
    );
    const p = combinePerformance([a], "2025-01-01", "2025-11-05");
    assert.equal(p.series.length, 309);
    assert.deepEqual(p.series[0], { date: "2025-01-01", valueCents: 0, investedCents: 0 });
    assert.deepEqual(p.series.at(-1), { date: "2025-11-05", valueCents: 5_500_000, investedCents: 5_000_000 });
    assert.equal(p.returnBps, 1_000);
    // The comparison reads "yours" off the series: a fund that stood still leaves the money as it was, against 10% here.
    const flat = compareWithIndex({ from: p.from, to: p.to, startCents: p.startCents, flows: p.flows, values: p.series }, [
      { date: "2024-12-31", level: 1 },
      { date: "2025-11-05", level: 1 },
    ]);
    assert.ok(flat.ok);
    assert.deepEqual([flat.asOf, flat.investedCents, flat.yoursCents, flat.benchmarkCents, flat.yoursReturnBps, flat.benchmarkReturnBps], ["2025-11-05", 5_000_000, 5_500_000, 5_000_000, 1_000, 0]);
  });

  test("a return that starts late is annualized over its own span", () => {
    const a = accountPerformance(
      {
        id: "a",
        firstDate: "2025-01-01",
        hasHoldings: false,
        balances: [
          { date: "2025-01-01", cents: 100_000 },
          { date: "2026-02-05", cents: 110_000 },
        ],
        steps: [],
        activity: [],
      },
      "2024-06-01",
      "2026-02-05",
    );
    const p = combinePerformance([a], "2024-06-01", "2026-02-05");
    // 10% over the 400 days the money was in, as when the period starts on that day.
    assert.equal(p.returnBps, 1_000);
    assert.equal(p.annualizedBps, 909);
  });

  test("no accounts: empty", () => {
    const p = combinePerformance([], "2026-01-01", "2026-01-05");
    assert.equal(p.trackedFrom, null);
    assert.deepEqual(p.series, []);
    assert.equal(p.returnBps, null);
  });
});

describe("helpers", () => {
  test("Modified Dietz weighs money by the days it was invested", () => {
    assert.equal(modifiedDietzBps(100_000, [], 5_000, "2026-01-01", "2026-01-11"), 500);
    // $1,000 in halfway through a 10-day period counts as $500, after a start value.
    assert.equal(modifiedDietzBps(100_000, [["2026-01-06", 100_000]], 7_500, "2026-01-01", "2026-01-11"), 500);
    // With nothing at the start, the first money in is the start: $50 on $1,000 over its 5 days = 5%.
    assert.equal(modifiedDietzBps(0, [["2026-01-06", 100_000]], 5_000, "2026-01-01", "2026-01-11"), 500);
    // Then $500 more two days later, in for 3 of those 5 days: 6,500 / (100,000 + 50,000 × 3/5) = 5%.
    assert.equal(
      modifiedDietzBps(
        0,
        [
          ["2026-01-08", 50_000],
          ["2026-01-06", 60_000],
          ["2026-01-06", 40_000],
        ],
        6_500,
        "2026-01-01",
        "2026-01-11",
      ),
      500,
    );
    assert.equal(modifiedDietzBps(0, [["2026-01-11", 100_000]], 5_000, "2026-01-01", "2026-01-11"), null);
    assert.equal(modifiedDietzBps(0, [], 5_000, "2026-01-01", "2026-01-11"), null);
    assert.equal(modifiedDietzBps(100_000, [], 0, "2026-01-01", "2026-01-01"), null);
  });

  test("returnStart: the start value, else the first money in (that day's together)", () => {
    assert.deepEqual(returnStart(100, [["2026-01-03", 50]], "2026-01-01", "2026-01-11"), { from: "2026-01-01", startCents: 100 });
    assert.deepEqual(
      returnStart(
        0,
        [
          ["2026-01-05", 30],
          ["2026-01-03", 50],
          ["2026-01-03", 25],
          ["2025-12-31", 999],
          ["2026-01-12", 999],
          ["2026-01-02", 0],
        ],
        "2026-01-01",
        "2026-01-11",
      ),
      { from: "2026-01-03", startCents: 75 },
    );
    assert.equal(returnStart(0, [], "2026-01-01", "2026-01-11"), null);
  });

  test("thinOut keeps both ends", () => {
    const pts = Array.from({ length: 1000 }, (_, i) => i);
    const thin = thinOut(pts, 100);
    assert.equal(thin.length, 100);
    assert.equal(thin[0], 0);
    assert.equal(thin.at(-1), 999);
    assert.deepEqual(thinOut([1, 2, 3], 10), [1, 2, 3]);
  });
});
