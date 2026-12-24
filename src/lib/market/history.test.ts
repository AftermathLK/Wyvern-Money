import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BENCHMARK_HISTORY_DAYS, HISTORY_DAYS, barDay, fundSearchQueries, historyFetchStart, newSplit, readChartEvents, readSplitRatios, FUND_SEARCH_TRIES } from "@/lib/market/history";
import { addDays } from "@/lib/dates";

const today = "2026-12-12";

describe("historyFetchStart", () => {
  test("a first fetch reaches the whole range: 400 days, or about ten years for a comparison fund", () => {
    assert.deepEqual(historyFetchStart({ through: null, historyStart: null }, today, false), { from: addDays(today, -HISTORY_DAYS), full: true });
    assert.deepEqual(historyFetchStart({ through: null, historyStart: null }, today, true), { from: addDays(today, -BENCHMARK_HISTORY_DAYS), full: true });
    assert.equal(addDays(today, -BENCHMARK_HISTORY_DAYS), "2016-12-04");
  });

  test("later fetches overlap the newest week", () => {
    assert.deepEqual(historyFetchStart({ through: "2026-12-10", historyStart: "2025-11-07" }, today, false), { from: "2026-12-03", full: false });
  });

  test("history fetched before dividends were stored is fetched in full once, so its past year's dividends arrive", () => {
    assert.deepEqual(historyFetchStart({ through: "2026-12-10", historyStart: null }, today, false), { from: "2025-11-07", full: true });
    assert.equal(addDays(today, -HISTORY_DAYS), "2025-11-07");
    // Once asked for, only the newest week again.
    assert.deepEqual(historyFetchStart({ through: "2026-12-12", historyStart: "2025-11-07" }, "2026-12-14", false), { from: "2026-12-05", full: false });
  });

  test("a held fund that became a comparison fund is fetched in full once", () => {
    const held = { through: "2026-12-10", historyStart: "2025-11-07" };
    assert.deepEqual(historyFetchStart(held, today, true), { from: "2016-12-04", full: true });
    // Once asked for, it isn't asked again, even when the fund's closes start later than that.
    const after = { through: "2026-12-11", historyStart: "2016-12-04" };
    assert.deepEqual(historyFetchStart(after, "2026-12-13", true), { from: "2026-12-04", full: false });
    // A year on, the range it asked for is still behind the one wanted.
    assert.equal(historyFetchStart(after, "2027-12-13", true).full, false);
  });
});

describe("readChartEvents", () => {
  test("dividends by ex-day in the exchange's zone, from Unix seconds or dates; two on a day add up", () => {
    // 2026-03-27 13:30 UTC = 09:30 in New York; 2026-03-27 02:00 UTC is still the 26th there.
    const at = (iso: string) => Date.parse(iso) / 1000;
    const e = readChartEvents(
      {
        dividends: [
          { amount: 1.8148, date: at("2026-03-27T13:30:00Z") },
          { amount: 0.25, date: new Date("2026-03-27T13:30:00Z") },
          { amount: 0.5, date: at("2026-03-27T02:00:00Z") },
          { amount: -1, date: at("2026-06-26T13:30:00Z") },
          { amount: 1, date: "not a date" },
          "junk",
        ],
      },
      "America/New_York",
    );
    assert.deepEqual([...e.dividends], [
      ["2026-03-26", "0.500000"],
      ["2026-03-27", "2.064800"],
    ]);
    assert.deepEqual(e.splits, []);
  });

  test("splits, oldest first; a 1:1 'split' and an object of events also read", () => {
    const at = (iso: string) => Date.parse(iso) / 1000;
    const e = readChartEvents(
      {
        splits: {
          a: { date: at("2026-06-10T13:30:00Z"), numerator: 2, denominator: 1, splitRatio: "2:1" },
          b: { date: at("2025-01-15T14:30:00Z"), numerator: 1, denominator: 4 },
          c: { date: at("2026-07-01T13:30:00Z"), numerator: 1, denominator: 1 },
        },
      },
      "America/New_York",
    );
    assert.deepEqual(e.splits, ["2025-01-15", "2026-06-10"]);
    assert.deepEqual(readChartEvents(undefined, "UTC"), { dividends: new Map(), splits: [] });
  });

  test("split ratios by day, with Date or seconds; a 1:1 and a malformed one skipped", () => {
    const at = (iso: string) => Date.parse(iso) / 1000;
    const r = readSplitRatios(
      {
        splits: [
          { date: new Date("2026-06-10T13:30:00Z"), numerator: 16, denominator: 1 },
          { date: at("2025-01-15T14:30:00Z"), numerator: 1, denominator: 4 },
          { date: at("2026-07-01T13:30:00Z"), numerator: 1, denominator: 1 },
          { date: at("2026-08-01T13:30:00Z"), numerator: 3 },
        ],
      },
      "America/New_York",
    );
    assert.deepEqual([...r], [
      ["2025-01-15", { numerator: 1, denominator: 4 }],
      ["2026-06-10", { numerator: 16, denominator: 1 }],
    ]);
    assert.equal(readSplitRatios(undefined, "UTC").size, 0);
  });

  test("fund searches: the name, without its class code, one word left out, then shorter", () => {
    const q = fundSearchQueries("Sample Brand Target Index 2035 K");
    assert.deepEqual(q.slice(0, 3), ["Sample Brand Target Index 2035 K", "Sample Brand Target Index 2035", "Brand Target Index 2035"]);
    assert.ok(q.includes("Sample Target Index 2035"));
    assert.ok(q.every((s) => s.includes("2035") || s.split(" ").length >= 3));
    assert.ok(q.length <= FUND_SEARCH_TRIES && new Set(q).size === q.length);
    assert.deepEqual(fundSearchQueries("Bond Fund"), ["Bond Fund"]);
    assert.deepEqual(fundSearchQueries(""), []);
  });

  test("barDay falls back to UTC for an unknown zone", () => {
    assert.equal(barDay(new Date("2026-03-27T02:00:00Z"), "Not/AZone"), "2026-03-27");
    assert.equal(barDay(new Date("nope"), "UTC"), null);
  });
});

describe("newSplit", () => {
  test("only a split newer than the last one handled", () => {
    assert.equal(newSplit([], null), null);
    assert.equal(newSplit(["2026-06-10"], null), "2026-06-10");
    assert.equal(newSplit(["2025-01-15", "2026-06-10"], "2026-06-10"), null);
    assert.equal(newSplit(["2026-06-10", "2026-12-01"], "2026-06-10"), "2026-12-01");
  });
});
