import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dividendFacts,
  dividendsKnownFrom,
  dividendSummary,
  frequencyLabel,
  isCashLike,
  payFrequency,
  positionYearCents,
  shiftMonths,
  type DividendFacts,
  type DividendHolding,
  type DividendPayment,
} from "./dividends";

const TODAY = "2026-12-12";
const pays = (list: string): DividendPayment[] =>
  list
    .trim()
    .split(/\s+/)
    .map((p) => {
      const [date, amount] = p.split("=");
      return { date, amount };
    });

// Shaped like a quarterly ETF's and a monthly bond fund's last 13 months (amounts made up to the same pattern).
const QUARTERLY = pays("2025-12-22=0.951 2026-03-27=0.998 2026-06-26=1.044 2026-09-28=0.956");
const MONTHLY = pays(
  "2025-11-03=0.244 2025-12-01=0.239 2025-12-18=0.247 2026-02-02=0.245 2026-03-02=0.228 2026-04-01=0.25 2026-05-01=0.242 " +
    "2026-06-01=0.247 2026-07-01=0.244 2026-08-03=0.252 2026-09-01=0.253 2026-10-01=0.249 2026-11-02=0.257 2026-12-01=0.254",
);

describe("shiftMonths", () => {
  it("keeps the day, or the last of a shorter month", () => {
    assert.equal(shiftMonths("2026-12-12", -12), "2025-12-12");
    assert.equal(shiftMonths("2026-01-31", 1), "2026-02-28");
    assert.equal(shiftMonths("2024-02-29", -12), "2023-02-28");
    assert.equal(shiftMonths("2025-12-18", 12), "2026-12-18");
  });
});

describe("payFrequency", () => {
  it("reads the schedule from the median gap", () => {
    assert.equal(payFrequency(QUARTERLY.map((p) => p.date)), 4); // gaps 95, 91, 94
    assert.equal(payFrequency(MONTHLY.map((p) => p.date)), 12); // a 17-day and a 46-day gap among 30s
    assert.equal(payFrequency(["2026-06-20", "2026-12-18"]), 2);
    assert.equal(payFrequency(["2025-12-05", "2026-02-06"]), null); // 63 days: no schedule
    assert.equal(payFrequency(["2026-02-06"]), null);
    assert.equal(payFrequency([]), null);
  });
});

describe("dividendFacts", () => {
  it("counts a quarterly payer's newest four and dates the next a year after last year's", () => {
    assert.deepEqual(dividendFacts(QUARTERLY, TODAY, "2025-11-07"), {
      status: "known",
      perShare: "3.949000",
      counted: 4,
      from: "2025-12-22",
      to: "2026-09-28",
      perYear: 4,
      nextEx: "2026-12-22",
    });
  });

  it("counts a monthly payer's newest twelve: an early December payment stands in for January", () => {
    // 400 days back is 2025-11-07, so November 2025 isn't read; the newest 12 start at 2025-12-18.
    const f = dividendFacts(MONTHLY, TODAY, "2025-11-07");
    assert.deepEqual(f, { status: "known", perShare: "2.968000", counted: 12, from: "2025-12-18", to: "2026-12-01", perYear: 12, nextEx: "2026-12-18" });
  });

  it("doesn't count a fifth quarter when this year's date comes a few days before last year's", () => {
    // The last 12 months (after 2025-12-14) hold five payments, 2.55 a share; the schedule's newest four are 2.05.
    const drift = pays("2025-12-15=0.50 2026-03-16=0.50 2026-06-15=0.50 2026-09-15=0.50 2026-12-11=0.55");
    const f = dividendFacts(drift, "2026-12-14", "2025-11-01");
    assert.equal(f.status, "known");
    if (f.status !== "known") return;
    assert.equal(f.perShare, "2.050000");
    assert.equal(f.counted, 4);
    assert.equal(f.from, "2026-03-16");
    assert.equal(f.nextEx, "2027-03-16");
  });

  it("counts the last 12 months' payments without a schedule, and dates nothing", () => {
    // A mutual fund's December distribution falls out of the year; February's stays in.
    const f = dividendFacts(pays("2025-12-05=1.09 2026-02-06=0.042"), TODAY, "2025-11-07");
    assert.deepEqual(f, { status: "known", perShare: "0.042000", counted: 1, from: "2026-02-06", to: "2026-02-06", perYear: null, nextEx: null });
  });

  it("treats a schedule that stopped like no schedule", () => {
    // The newest of three quarterly payments is 175 days old: more than one and a half quarters (137 days).
    const f = dividendFacts(pays("2025-12-20=0.30 2026-03-20=0.30 2026-06-20=0.30"), TODAY, "2025-11-07");
    assert.deepEqual(f, { status: "known", perShare: "0.900000", counted: 3, from: "2025-12-20", to: "2026-06-20", perYear: null, nextEx: null });
  });

  it("dates the next payment of a schedule younger than a year, counting what it paid so far", () => {
    const f = dividendFacts(pays("2026-08-03=0.10 2026-09-01=0.10 2026-10-01=0.10 2026-11-02=0.10 2026-12-01=0.10"), TODAY, "2020-01-02");
    assert.deepEqual(f, { status: "known", perShare: "0.500000", counted: 5, from: "2026-08-03", to: "2026-12-01", perYear: null, nextEx: "2027-01-01" });
  });

  it("knows when a fund that pays once a year pays next, and what it pays before this year's comes", () => {
    const yearly = pays("2024-12-20=0.90 2025-12-19=0.95");
    for (const today of ["2026-01-10", "2026-06-30", "2026-12-22"]) {
      assert.deepEqual(dividendFacts(yearly, today, "2020-01-02"), { status: "known", perShare: "0.950000", counted: 1, from: "2025-12-19", to: "2025-12-19", perYear: 1, nextEx: "2026-12-19" }, today);
    }
  });

  it("counts a special payment beside the regular ones, and dates the next by those", () => {
    // Quarterly, with a special one three weeks after August's and another as the newest payment.
    const special = pays("2025-11-14=1.00 2026-02-13=1.10 2026-05-15=1.10 2026-08-14=1.20 2026-09-04=15.00 2026-11-13=1.20");
    assert.deepEqual(dividendFacts(special, TODAY, "2025-11-07"), { status: "known", perShare: "19.600000", counted: 5, from: "2026-02-13", to: "2026-11-13", perYear: 4, nextEx: "2027-02-13" });
    const newest = dividendFacts([...QUARTERLY, { date: "2026-10-20", amount: "2" }], TODAY, "2025-11-07");
    assert.deepEqual(newest, { status: "known", perShare: "5.949000", counted: 5, from: "2025-12-22", to: "2026-10-20", perYear: 4, nextEx: "2026-12-22" });
  });

  it("knows a security that paid nothing, and only when its prices cover the year", () => {
    assert.deepEqual(dividendFacts([], TODAY, "2025-11-07"), { status: "known", perShare: "0.000000", counted: 0, from: null, to: null, perYear: null, nextEx: null });
    // A year ago is 2025-12-12: prices starting up to a week later still cover it.
    assert.equal(dividendFacts(QUARTERLY, TODAY, "2025-12-19").status, "known");
    assert.deepEqual(dividendFacts(QUARTERLY, TODAY, "2025-12-20"), { status: "unknown", reason: "no_history" });
    assert.deepEqual(dividendFacts(QUARTERLY, TODAY, null), { status: "unknown", reason: "no_history" });
  });

  it("ignores payments after today and amounts that aren't above zero", () => {
    const f = dividendFacts([...QUARTERLY, { date: "2026-12-22", amount: "1.000" }, { date: "2026-10-01", amount: "0" }], TODAY, "2025-11-07");
    assert.equal(f.status === "known" && f.perShare, "3.949000");
  });

  it("past due: the estimate can be before today when the payment hasn't been seen yet", () => {
    const f = dividendFacts(QUARTERLY, "2026-12-30", "2025-11-07");
    // 2025-12-22 is no longer in the last 12 months, but the schedule still counts it: four a year.
    assert.equal(f.status === "known" && f.perShare, "3.949000");
    assert.equal(f.status === "known" && f.nextEx, "2026-12-22");
  });
});

describe("isCashLike", () => {
  it("money market funds and cash: interest, not dividends", () => {
    assert.equal(isCashLike("MONEYMARKET", "etf"), true);
    assert.equal(isCashLike(null, "cash"), true);
    assert.equal(isCashLike("MUTUALFUND", "cash"), false);
    assert.equal(isCashLike(null, "equity"), false);
    assert.equal(isCashLike("CRYPTOCURRENCY", "crypto"), false);
  });
});

describe("positionYearCents", () => {
  it("shares × a year per share, to the cent half up; nothing for no or negative shares", () => {
    assert.equal(positionYearCents("212.5", "3.949000"), 83916); // $839.1625
    assert.equal(positionYearCents("1", "0.005"), 1);
    assert.equal(positionYearCents("1", "0.004"), 0);
    assert.equal(positionYearCents("0", "3.949"), 0);
    assert.equal(positionYearCents("-5", "1"), 0);
  });
});

describe("dividendSummary", () => {
  const known = (perShare: string, nextEx: string | null, perYear: 4 | 12 | null): DividendFacts => ({
    status: "known",
    perShare,
    counted: perYear ?? 0,
    from: null,
    to: null,
    perYear,
    nextEx,
  });
  const holdings: DividendHolding[] = [
    {
      key: "VTI",
      ticker: "VTI",
      name: "Total stock ETF",
      facts: known("3.949000", "2026-12-22", 4),
      positions: [
        { holdingId: "a", quantity: "212.5", valueCents: 6_766_425, costBasisCents: 5_200_000 },
        { holdingId: "b", quantity: "10", valueCents: 318_420, costBasisCents: null },
      ],
    },
    { key: "BND", ticker: "BND", name: "Bond ETF", facts: known("2.968000", "2026-12-18", 12), positions: [{ holdingId: "c", quantity: "180", valueCents: 1_333_080, costBasisCents: 1_346_400 }] },
    { key: "NVDA", ticker: "NVDA", name: "A stock", facts: known("0.000000", null, null), positions: [{ holdingId: "d", quantity: "20", valueCents: 362_800, costBasisCents: 290_000 }] },
    { key: "VMFXX", ticker: "VMFXX", name: "Money market", facts: { status: "cash" }, positions: [{ holdingId: "e", quantity: "1840.55", valueCents: 184_055, costBasisCents: 184_055 }] },
    { key: "key:sv", ticker: null, name: "Stable Value Fund", facts: { status: "unknown", reason: "no_ticker" }, positions: [{ holdingId: "f", quantity: "1", valueCents: 500_000, costBasisCents: null }] },
  ];

  it("adds up a year, the yields and the groups (worked by hand)", () => {
    const s = dividendSummary(holdings, TODAY);
    // VTI: 212.5 × 3.949 = $839.16 and 10 × 3.949 = $39.49; BND: 180 × 2.968 = $534.24.
    assert.deepEqual(
      s.rows.map((r) => [r.key, r.yearCents, r.valueCents, r.yieldBps, r.costCents, r.costYearCents, r.yieldOnCostBps]),
      [
        ["VTI", 87_865, 7_084_845, 124, 5_200_000, 83_916, 161],
        ["BND", 53_424, 1_333_080, 401, 1_346_400, 53_424, 397],
      ],
    );
    assert.equal(s.yearCents, 141_289);
    // The stock that paid nothing counts in both yields: on $87,807.25 of value and $68,364 paid.
    assert.equal(s.valueCents, 8_780_725);
    assert.equal(s.yieldBps, 161);
    assert.equal(s.costCents, 6_836_400);
    assert.equal(s.costYearCents, 137_340);
    assert.equal(s.yieldOnCostBps, 201);
    assert.deepEqual(s.next, { date: "2026-12-18", names: ["BND"] });
    assert.deepEqual(s.none, { count: 1, valueCents: 362_800, names: ["NVDA"] });
    assert.deepEqual(s.cash, { count: 1, valueCents: 184_055, names: ["VMFXX"] });
    assert.deepEqual(s.unknown, { count: 1, valueCents: 500_000, names: ["Stable Value Fund"] });
    assert.equal(s.valueCents + s.cash.valueCents + s.unknown.valueCents, 9_464_780);
  });

  it("names everyone going ex on the soonest day ahead, else the soonest due one", () => {
    const same = holdings.map((h) => (h.key === "VTI" ? { ...h, facts: known("3.949000", "2026-12-18", 4) } : h));
    assert.deepEqual(dividendSummary(same, TODAY).next, { date: "2026-12-18", names: ["VTI", "BND"] });
    assert.deepEqual(dividendSummary(holdings, "2026-12-20").next, { date: "2026-12-22", names: ["VTI"] });
    assert.deepEqual(dividendSummary(holdings, "2026-12-23").next, { date: "2026-12-18", names: ["BND"] });
  });

  it("has no yields with nothing known", () => {
    const s = dividendSummary(holdings.slice(3), TODAY);
    assert.deepEqual([s.rows.length, s.yearCents, s.yieldBps, s.yieldOnCostBps, s.next], [0, 0, null, null, null]);
  });

  it("knows dividends from the later of the full fetch's start and the first close", () => {
    // History fetched before dividends were stored: its closes go back, its dividends don't.
    assert.equal(dividendsKnownFrom(undefined, "2025-11-03"), null);
    assert.equal(dividendsKnownFrom(null, "2025-11-03"), null);
    assert.equal(dividendFacts(pays("2026-09-25=1.0"), TODAY, dividendsKnownFrom(undefined, "2025-11-03")).status, "unknown");
    // Fetched in full since: the closes older than that fetch don't make older dividends known.
    assert.equal(dividendsKnownFrom("2025-11-07", "2025-11-03"), "2025-11-07");
    assert.equal(dividendsKnownFrom("2016-12-04", "2025-11-03"), "2025-11-03");
    assert.equal(dividendFacts(pays("2026-09-25=1.0"), TODAY, dividendsKnownFrom("2025-11-07", "2025-11-03")).status, "known");
    // A fund younger than its fetch, no prices, or a malformed start.
    assert.equal(dividendsKnownFrom("2025-11-07", "2026-03-02"), "2026-03-02");
    assert.equal(dividendsKnownFrom("2025-11-07", null), null);
    assert.equal(dividendsKnownFrom(20251107, "2025-11-03"), null);
    assert.equal(dividendsKnownFrom("2025-13-40", "2025-11-03"), null);
  });

  it("labels the schedule", () => {
    assert.deepEqual([frequencyLabel(12), frequencyLabel(4), frequencyLabel(2), frequencyLabel(1), frequencyLabel(null)], ["Monthly", "Quarterly", "Twice a year", "Yearly", "Varies"]);
  });
});
