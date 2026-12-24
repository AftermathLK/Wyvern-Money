import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays } from "@/lib/dates";
import {
  BENCHMARKS,
  BENCHMARK_SYMBOLS,
  benchmarkFunds,
  blendIndex,
  compareWithIndex,
  indexIsStale,
  levelAt,
  parseBenchmark,
  totalReturnIndex,
  type Close,
  type IndexPoint,
} from "@/lib/finance/benchmarks";

const near = (a: number, b: number, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const idx = (pairs: [string, number][]): IndexPoint[] => pairs.map(([date, level]) => ({ date, level }));

describe("choices", () => {
  test("parseBenchmark: absent or unknown → the S&P 500, none → no comparison", () => {
    assert.equal(parseBenchmark(undefined), "sp500");
    assert.equal(parseBenchmark("nope"), "sp500");
    assert.equal(parseBenchmark("none"), null);
    assert.equal(parseBenchmark("6040"), "6040");
    assert.equal(parseBenchmark("bonds"), "bonds");
  });

  test("the funds behind them, each once, and the mix's weights add to 100%", () => {
    assert.deepEqual([...BENCHMARK_SYMBOLS].sort(), ["BND", "VOO", "VT", "VTI"]);
    for (const b of Object.values(BENCHMARKS)) assert.equal(b.parts.reduce((s, p) => s + p.weightBps, 0), 10_000, b.id);
    assert.equal(benchmarkFunds(BENCHMARKS["6040"]), "VTI 60% · BND 40%");
    assert.equal(benchmarkFunds(BENCHMARKS.sp500), "VOO");
  });
});

describe("totalReturnIndex", () => {
  test("close plus the dividend going ex, over the previous close", () => {
    // 100 → 102 with a $1 dividend → 101: 1, 103/100 = 1.03, 1.03 × 101/102.
    const index = totalReturnIndex(
      [
        { date: "2026-01-02", close: "100" },
        { date: "2026-01-05", close: "102" },
        { date: "2026-01-06", close: "101" },
      ],
      [{ date: "2026-01-05", amount: "1.00" }],
    );
    assert.deepEqual(
      index.map((p) => p.date),
      ["2026-01-02", "2026-01-05", "2026-01-06"],
    );
    near(index[0].level, 1);
    near(index[1].level, 1.03);
    near(index[2].level, (1.03 * 101) / 102);
  });

  test("a dividend on a day without a close counts on the next one; one on the first day is behind it", () => {
    const closes: Close[] = [
      { date: "2026-01-02", close: "100" },
      { date: "2026-01-05", close: "100" },
    ];
    const weekend = totalReturnIndex(closes, [
      { date: "2026-01-02", amount: "5" },
      { date: "2026-01-03", amount: "2" },
    ]);
    near(weekend[1].level, 1.02);
    // Unsorted input, a repeated day (the last one wins) and a zero close are all handled.
    const messy = totalReturnIndex(
      [
        { date: "2026-01-05", close: "110" },
        { date: "2026-01-02", close: "0" },
        { date: "2026-01-01", close: "100" },
        { date: "2026-01-05", close: "120" },
      ],
      [],
    );
    assert.equal(messy.length, 2);
    near(messy[1].level, 1.2);
    assert.deepEqual(totalReturnIndex([], []), []);
  });

  test("a fund that pays everything out stays level when its price falls by the dividend", () => {
    const index = totalReturnIndex(
      [
        { date: "2026-02-02", close: "50" },
        { date: "2026-02-03", close: "49.5" },
      ],
      [{ date: "2026-02-03", amount: "0.5" }],
    );
    near(index[1].level, 1);
  });
});

describe("blendIndex", () => {
  const A = idx([
    ["2026-01-05", 1],
    ["2026-01-06", 1.1],
    ["2026-01-07", 0.99],
  ]);
  const B = idx([
    ["2026-01-05", 1],
    ["2026-01-06", 1],
    ["2026-01-07", 1.1],
  ]);

  test("kept at 60/40 every day", () => {
    // Day 1: 0.6 × 1.1 + 0.4 × 1 = 1.06. Day 2: 1.06 × (0.6 × 0.9 + 0.4 × 1.1) = 1.06 × 0.98.
    const mix = blendIndex([
      { weightBps: 6000, index: A },
      { weightBps: 4000, index: B },
    ]);
    near(mix[0].level, 1);
    near(mix[1].level, 1.06);
    near(mix[2].level, 1.06 * 0.98);
  });

  test("a part without a close that day stays where it was", () => {
    const gappy = idx([
      ["2026-01-05", 1],
      ["2026-01-07", 1.1],
    ]);
    const mix = blendIndex([
      { weightBps: 6000, index: A },
      { weightBps: 4000, index: gappy },
    ]);
    assert.equal(mix.length, 3);
    near(mix[1].level, 1.06);
    near(mix[2].level, 1.06 * 0.98);
  });

  test("starts when every part has started; one part is itself; an empty part gives nothing", () => {
    const late = idx([
      ["2026-01-06", 2],
      ["2026-01-07", 2.2],
    ]);
    const mix = blendIndex([
      { weightBps: 5000, index: A },
      { weightBps: 5000, index: late },
    ]);
    assert.equal(mix[0].date, "2026-01-06");
    near(mix[1].level, 0.5 * 0.9 + 0.5 * 1.1);
    assert.equal(blendIndex([{ weightBps: 10_000, index: A }]), A);
    assert.deepEqual(blendIndex([{ weightBps: 5000, index: A }, { weightBps: 5000, index: [] }]), []);
  });
});

describe("levelAt", () => {
  test("the last level on or before the day", () => {
    const index = idx([
      ["2026-01-02", 1],
      ["2026-01-05", 1.5],
    ]);
    assert.equal(levelAt(index, "2026-01-01"), null);
    assert.equal(levelAt(index, "2026-01-02"), 1);
    assert.equal(levelAt(index, "2026-01-04"), 1);
    assert.equal(levelAt(index, "2026-01-09"), 1.5);
  });
});

describe("compareWithIndex", () => {
  const index = idx([
    ["2026-03-02", 1],
    ["2026-03-03", 1.1],
    ["2026-03-04", 1.21],
  ]);

  test("worked by hand: $1,000 at the start and $110 on day one", () => {
    // Units: 100,000 + 11,000 / 1.1 = 110,000. Day one: 121,000. Day two: 110,000 × 1.21 = 133,100.
    // Modified Dietz over 2 days: base 100,000 × 2 + 11,000 × 1 = 211,000.
    // Index: 22,100 × 2 / 211,000 = 20.95%. Yours ($1,250): 14,000 × 2 / 211,000 = 13.27%.
    const r = compareWithIndex(
      {
        from: "2026-03-02",
        to: "2026-03-04",
        startCents: 100_000,
        flows: [["2026-03-03", 11_000]],
        values: [
          { date: "2026-03-02", valueCents: 100_000 },
          { date: "2026-03-03", valueCents: 120_000 },
          { date: "2026-03-04", valueCents: 125_000 },
        ],
      },
      index,
    );
    assert.ok(r.ok);
    assert.equal(r.asOf, "2026-03-04");
    assert.equal(r.investedCents, 111_000);
    assert.equal(r.benchmarkCents, 133_100);
    assert.equal(r.yoursCents, 125_000);
    assert.equal(r.benchmarkReturnBps, 2095);
    assert.equal(r.yoursReturnBps, 1327);
    assert.equal(r.ranOutOn, null);
    assert.deepEqual(
      [...r.byDay],
      [
        ["2026-03-02", 100_000],
        ["2026-03-03", 121_000],
        ["2026-03-04", 133_100],
      ],
    );
  });

  test("a portfolio holding only the fund matches it, dividends, a weekend and a withdrawal included", () => {
    // Weekday closes that wander, a dividend every 21 trading days, money in and out on some days.
    const closes: Close[] = [];
    const dividends: { date: string; amount: string }[] = [];
    let day = "2026-01-02";
    let price = 80;
    for (let i = 0; i < 90; i++) {
      const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (wd !== 0 && wd !== 6) {
        price = Math.round(price * (1 + 0.013 * Math.sin(i * 1.7) + 0.002) * 100) / 100;
        closes.push({ date: day, close: price.toFixed(2) });
        if (closes.length % 21 === 0) dividends.push({ date: day, amount: "0.41" });
      }
      day = addDays(day, 1);
    }
    const fund = totalReturnIndex(closes, dividends);
    const from = closes[0].date;
    const to = addDays(day, -1);
    const flows: [string, number][] = [
      ["2026-01-10", 50_000], // a Saturday: bought at Friday's close
      ["2026-02-03", -25_000],
      ["2026-03-05", 12_345],
    ];
    // The holder's side, worked in shares: buys and sells at the last close, dividends bought back at the ex-day close.
    const closeOn = (d: string) => Number(closes.filter((c) => c.date <= d).at(-1)!.close);
    let shares = 100_000 / Number(closes[0].close);
    const values: { date: string; valueCents: number }[] = [{ date: from, valueCents: 100_000 }];
    for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) {
      const div = dividends.find((x) => x.date === d);
      if (div) shares *= 1 + Number(div.amount) / closeOn(d);
      const f = flows.find(([fd]) => fd === d);
      if (f) shares += f[1] / closeOn(d);
      values.push({ date: d, valueCents: Math.round(shares * closeOn(d)) });
    }
    const r = compareWithIndex({ from, to, startCents: 100_000, flows, values }, fund);
    assert.ok(r.ok);
    assert.equal(r.investedCents, 100_000 + 50_000 - 25_000 + 12_345);
    for (const v of values) assert.ok(Math.abs(r.byDay.get(v.date)! - v.valueCents) <= 1, `${v.date}: ${r.byDay.get(v.date)} vs ${v.valueCents}`);
    assert.ok(Math.abs(r.benchmarkCents - r.yoursCents) <= 1);
    assert.equal(r.benchmarkReturnBps, r.yoursReturnBps);
  });

  test("taking out more than the fund would hold is marked on that day", () => {
    const halved = idx([
      ["2026-03-02", 1],
      ["2026-03-03", 0.5],
    ]);
    const r = compareWithIndex(
      { from: "2026-03-02", to: "2026-03-03", startCents: 100_000, flows: [["2026-03-03", -60_000]], values: [{ date: "2026-03-03", valueCents: 70_000 }] },
      halved,
    );
    assert.ok(r.ok);
    assert.equal(r.ranOutOn, "2026-03-03");
    assert.equal(r.benchmarkCents, -10_000);
  });

  test("compared on the index's last close when it is older than today; later money stays out", () => {
    const r = compareWithIndex(
      {
        from: "2026-03-02",
        to: "2026-03-08",
        startCents: 100_000,
        flows: [
          ["2026-03-03", 11_000],
          ["2026-03-06", 5_000],
        ],
        values: [
          { date: "2026-03-04", valueCents: 125_000 },
          { date: "2026-03-06", valueCents: 131_000 },
        ],
      },
      index,
    );
    assert.ok(r.ok);
    assert.equal(r.asOf, "2026-03-04");
    assert.equal(r.investedCents, 111_000);
    assert.equal(r.yoursCents, 125_000);
    assert.equal(r.benchmarkCents, 133_100);
    assert.equal(r.byDay.has("2026-03-06"), false);
    assert.equal(indexIsStale("2026-03-04", "2026-03-08"), false);
    assert.equal(indexIsStale("2026-03-04", "2026-03-09"), true);
  });

  test("an account first recorded inside the period starts the money on its first day", () => {
    const r = compareWithIndex(
      {
        from: "2026-03-01",
        to: "2026-03-04",
        startCents: 0,
        flows: [["2026-03-03", 50_000]],
        values: [
          { date: "2026-03-03", valueCents: 50_000 },
          { date: "2026-03-04", valueCents: 52_000 },
        ],
      },
      index,
    );
    assert.ok(r.ok);
    assert.equal(r.benchmarkCents, 55_000);
    assert.equal(r.investedCents, 50_000);
    // Both returns measured from the first money in, Mar 3 to Mar 4: 2,000 and 5,000 on 50,000.
    assert.equal(r.yoursReturnBps, 400);
    assert.equal(r.benchmarkReturnBps, 1_000);
  });

  test("no comparison without closes, or when the index starts after the money", () => {
    const input = { from: "2026-03-01", to: "2026-03-04", startCents: 100_000, flows: [], values: [] };
    assert.deepEqual(compareWithIndex(input, []), { ok: false, reason: "no_history", indexFrom: null });
    assert.deepEqual(compareWithIndex(input, index), { ok: false, reason: "starts_later", indexFrom: "2026-03-02" });
  });

  test("a flat index with no money moving keeps the start value", () => {
    const flat = idx([
      ["2026-03-02", 1],
      ["2026-03-04", 1],
    ]);
    const r = compareWithIndex({ from: "2026-03-02", to: "2026-03-04", startCents: 98_765, flows: [], values: [{ date: "2026-03-04", valueCents: 99_000 }] }, flat);
    assert.ok(r.ok);
    assert.equal(r.benchmarkCents, 98_765);
    assert.equal(r.benchmarkReturnBps, 0);
  });
});
