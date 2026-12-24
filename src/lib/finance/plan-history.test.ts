import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import { planStatementProblems, type PlanActivity, type PlanFund, type PlanStatement } from "@/lib/import/plan-statement";
import { quantityTimesPriceToCents, toDecimal6 } from "@/lib/money";
import {
  anchoredPrices,
  planActivityType,
  planFundId,
  planHistory,
  planRowDescription,
  planSecurityKey,
  referenceFitBps,
  type ReferencePrices,
} from "./plan-history";

/* Everything here is synthetic: made-up funds, prices and units. */

const weekday = (d: ISODate) => {
  const w = new Date(`${d}T00:00:00Z`).getUTCDay();
  return w !== 0 && w !== 6;
};
const lastWeekday = (d: ISODate): ISODate => (weekday(d) ? d : lastWeekday(addDays(d, -1)));

/** A fund whose close rises a cent each business day from `base`. */
function rising(base: number, from: ISODate, to: ISODate): Map<ISODate, number> {
  const out = new Map<ISODate, number>();
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (weekday(d)) out.set(d, Math.round((base + 0.01 * n++) * 100) / 100);
  return out;
}

const SMPL = rising(10, "2029-12-02", "2030-09-30");
const BND = rising(20, "2029-12-02", "2030-09-30");
const price = (m: Map<ISODate, number>, d: ISODate) => m.get(lastWeekday(d))!;
const own = (symbol: string, closes: Map<ISODate, number>): ReferencePrices => ({ symbol, closes, splits: new Map(), own: true });

const cents = (units: string, p: number) => quantityTimesPriceToCents(units, toDecimal6(p));
const row = (date: ISODate, fund: string, kind: PlanActivity["kind"], units: string, p: number): PlanActivity => ({
  date,
  fund,
  kind,
  label: kind === "contribution" ? "Money In" : kind,
  price: toDecimal6(p),
  units,
  amountCents: cents(units, p),
});
const fund = (name: string, ticker: string | null, f: Partial<PlanFund>): PlanFund => ({
  name,
  ticker,
  beginningCents: 0,
  moneyInCents: 0,
  moneyOutCents: 0,
  transfersCents: 0,
  feesCents: 0,
  gainCents: 0,
  endingCents: 0,
  units: "0.000000",
  ...f,
});
/** Fills in each fund's gain and the summary so the statement adds up. */
function statement(from: ISODate, to: ISODate, funds: PlanFund[], activity: PlanActivity[]): PlanStatement {
  for (const f of funds) {
    f.moneyInCents = activity.filter((a) => a.fund === f.name && a.kind === "contribution").reduce((s, a) => s + a.amountCents, 0);
    f.gainCents = f.endingCents - f.beginningCents - f.moneyInCents + f.moneyOutCents - f.transfersCents - f.feesCents;
  }
  const sum = (k: keyof PlanFund) => funds.reduce((s, f) => s + (f[k] as number), 0);
  const base = {
    from,
    to,
    account: "ZZ000000 00001",
    plan: "401(k) Plan",
    beginningCents: sum("beginningCents"),
    endingCents: sum("endingCents"),
    yoursCents: sum("moneyInCents"),
    employerCents: 0,
    moneyOutCents: 0,
    feesCents: sum("feesCents"),
    gainCents: sum("gainCents"),
    funds,
    activity,
  };
  const s = { ...base, problems: planStatementProblems(base) };
  assert.deepEqual(s.problems, []);
  return s;
}

const A = "Sample Index Fund";
const B = "Sample Bond Fund";
// Q1: 100 units, 15 more on Jan 15. Q2: 5 more on Apr 15; on May 15 all of A goes into B; 2 units of B on Jun 14.
const q1 = statement(
  "2030-01-01",
  "2030-03-31",
  [fund(A, "SMPLX", { beginningCents: cents("100.000000", price(SMPL, "2029-12-31")), units: "115.000000", endingCents: cents("115.000000", price(SMPL, "2030-03-31")) })],
  [row("2030-01-15", A, "contribution", "15.000000", price(SMPL, "2030-01-15"))],
);
const moved = cents("120.000000", price(SMPL, "2030-05-15"));
const bUnits = toDecimal6((moved / 100 / price(BND, "2030-05-15")).toFixed(6));
const bEnd = toDecimal6((Number(bUnits) + 2).toFixed(6));
const q2 = statement(
  "2030-04-01",
  "2030-06-30",
  [
    fund(A, "SMPLX", { beginningCents: q1.endingCents, transfersCents: -moved }),
    fund(B, "BNDX", { transfersCents: moved, units: bEnd, endingCents: cents(bEnd, price(BND, "2030-06-30")) }),
  ],
  [row("2030-04-15", A, "contribution", "5.000000", price(SMPL, "2030-04-15")), row("2030-06-14", B, "contribution", "2.000000", price(BND, "2030-06-14"))],
);
const refs = new Map([
  ["SMPLX", own("SMPLX", SMPL)],
  ["BNDX", own("BNDX", BND)],
]);

describe("planHistory", () => {
  const plan = planHistory({ statements: [q2, q1], references: refs, ownFrom: "2030-08-01", activityFrom: "2030-06-01", today: "2030-09-15" });
  const day = (d: ISODate) => plan.days.find((x) => x.date === d)!;
  const units = (d: ISODate, f: string) => day(d).holdings.find((h) => h.fund === f)?.units;

  it("starts on the first statement's beginning and stops the day before the account's own history", () => {
    assert.deepEqual(plan.problems, []);
    assert.equal(plan.from, "2029-12-31");
    assert.equal(plan.to, "2030-07-31");
    assert.deepEqual(plan.carried, { from: "2030-07-01", to: "2030-07-31" });
  });

  it("keeps every statement's own balance and holdings on its days", () => {
    for (const [d, s, cents] of [
      ["2029-12-31", "statement", q1.beginningCents],
      ["2030-03-31", "statement", q1.endingCents],
      ["2030-06-30", "statement", q2.endingCents],
    ] as const) {
      assert.equal(day(d).source, s);
      assert.equal(day(d).balanceCents, cents);
      assert.equal(
        day(d).holdings.reduce((t, h) => t + h.valueCents, 0),
        cents,
      );
    }
  });

  it("prices the days between from the funds' closes, with the units of each day", () => {
    assert.equal(units("2030-01-14", "SMPLX"), "100.000000");
    assert.equal(units("2030-01-15", "SMPLX"), "115.000000");
    assert.equal(day("2030-02-12").source, "priced");
    assert.equal(day("2030-02-12").balanceCents, cents("115.000000", price(SMPL, "2030-02-12")));
    // A weekend takes Friday's price.
    assert.equal(day("2030-02-16").balanceCents, cents("115.000000", price(SMPL, "2030-02-15")));
  });

  it("dates an exchange between funds by the day whose prices explain its dollars", () => {
    assert.deepEqual(
      plan.exchanges.map((e) => [e.date, e.how, e.legs.map((l) => l.fund)]),
      [["2030-05-15", "price", ["SMPLX", "BNDX"]]],
    );
    assert.equal(units("2030-05-14", "SMPLX"), "120.000000");
    assert.equal(units("2030-05-15", "SMPLX"), "0.000000");
    assert.equal(units("2030-05-16", "SMPLX"), undefined);
    assert.equal(units("2030-05-15", "BNDX"), bUnits);
    assert.equal(units("2030-06-14", "BNDX"), bEnd);
  });

  it("carries the last statement's units after it, at each day's prices", () => {
    assert.equal(day("2030-07-15").source, "priced");
    assert.equal(units("2030-07-15", "BNDX"), bEnd);
    assert.equal(day("2030-07-15").balanceCents, cents(bEnd, price(BND, "2030-07-15")));
  });

  it("adds only the rows before the account's own activity", () => {
    assert.deepEqual(
      plan.activity.map((a) => [a.date, a.fundId]),
      [
        ["2030-01-15", "SMPLX"],
        ["2030-04-15", "SMPLX"],
      ],
    );
    assert.equal(plan.activityCovered, 1);
  });

  it("refuses a missing quarter, overlapping ones and an account whose own history covers them", () => {
    const q3 = { ...q2, from: "2030-07-01", to: "2030-09-30", beginningCents: q2.endingCents };
    assert.match(planHistory({ statements: [q1, q3], references: refs, ownFrom: null, activityFrom: null, today: "2030-12-01" }).problems[0], /No statement covers 2030-04-01 to 2030-06-30/);
    const other = { ...q2, endingCents: q2.endingCents + 1 };
    assert.match(planHistory({ statements: [q1, q2, other], references: refs, ownFrom: null, activityFrom: null, today: "2030-12-01" }).problems[0], /Two different statements/);
    assert.match(planHistory({ statements: [q1, q2], references: refs, ownFrom: "2029-12-01", activityFrom: null, today: "2030-12-01" }).problems[0], /own history already covers/);
  });

  it("joins printed prices with straight lines for a fund without listed prices", () => {
    const flat = planHistory({ statements: [q1], references: new Map(), ownFrom: null, activityFrom: null, today: "2030-04-01" });
    // The Jan 15 and Mar 31 prices are printed; Feb 22 lies between them on the line.
    const p15 = price(SMPL, "2030-01-15");
    const p31 = Number((q1.funds[0].endingCents / 100 / 115).toFixed(4));
    const expected = p15 + ((p31 - p15) * 38) / 75;
    const got = Number(flat.days.find((d) => d.date === "2030-02-22")!.holdings[0].price);
    assert.ok(Math.abs(got - expected) < 0.000_01, `${got} vs ${expected}`);
    assert.equal(flat.funds[0].reference, null);
  });

  it("splits a fund's units with its own ticker, the value unchanged", () => {
    const closes = rising(0, "2029-12-02", "2030-04-30");
    for (const d of closes.keys()) closes.set(d, 10);
    const ref: ReferencePrices = { symbol: "SPLT", closes, splits: new Map([["2030-02-15", { numerator: 2, denominator: 1 }]]), own: true };
    const s = statement("2030-01-01", "2030-03-31", [fund("Splitting Fund", "SPLT", { beginningCents: 200_000, units: "200.000000", endingCents: 200_000 })], []);
    const split = planHistory({ statements: [s], references: new Map([["SPLT", ref]]), ownFrom: null, activityFrom: null, today: "2030-04-01" });
    const at = (d: ISODate) => split.days.find((x) => x.date === d)!.holdings[0];
    assert.deepEqual([at("2030-02-14").units, at("2030-02-14").price], ["100.000000", "20.000000"]);
    assert.deepEqual([at("2030-02-15").units, at("2030-02-15").price], ["200.000000", "10.000000"]);
    assert.ok(split.days.every((d) => d.balanceCents === 200_000));
    assert.deepEqual(split.splits, [{ date: "2030-02-15", fund: "SPLT", numerator: 2, denominator: 1 }]);
  });
});

describe("anchoredPrices and referenceFitBps", () => {
  it("dates an exchange inside the first statement, from what its beginning balances bought", () => {
    // 100 shares of each before it; on February 14 the money of 40 of A goes to B.
    const day = "2030-02-14";
    const out = cents("40.000000", price(SMPL, day));
    const into = toDecimal6((out / 100 / price(BND, day)).toFixed(6));
    const bAfter = toDecimal6((100 + Number(into)).toFixed(6));
    const s = statement("2030-01-01", "2030-03-31", [
      fund(A, "SMPLX", { beginningCents: cents("100.000000", price(SMPL, "2029-12-31")), transfersCents: -out, units: "60.000000", endingCents: cents("60.000000", price(SMPL, "2030-03-31")) }),
      fund(B, "BNDX", { beginningCents: cents("100.000000", price(BND, "2029-12-31")), transfersCents: out, units: bAfter, endingCents: cents(bAfter, price(BND, "2030-03-31")) }),
    ], []);
    const h = planHistory({ statements: [s], references: refs, ownFrom: null, activityFrom: null, today: "2030-04-01" });
    assert.deepEqual([h.problems, h.notes, h.exchanges.map((e) => [e.date, e.how])], [[], [], [[day, "price"]]]);
    const units = (d: ISODate) => h.days.find((x) => x.date === d)!.holdings.map((x) => Math.round(Number(x.units)));
    assert.deepEqual([units("2029-12-31"), units("2030-02-13"), units(day)], [[100, 100], [100, 100], [Math.round(Number(bAfter)), 60]]);
  });

  it("prices a fund sold off before any statement printed a price of it by its own closes, or says why it can't", () => {
    const out = cents("100.000000", price(SMPL, "2030-02-12"));
    const begun = cents("100.000000", price(SMPL, "2029-12-31"));
    const s = statement(
      "2030-01-01",
      "2030-03-31",
      [
        fund(A, "SMPL", { beginningCents: begun, transfersCents: -out, gainCents: out - begun }),
        fund(B, "BNDX", {
          transfersCents: out, moneyInCents: cents("1.000000", price(BND, "2030-01-15")),
          units: toDecimal6((out / 100 / price(BND, "2030-02-12") + 1).toFixed(6)),
          endingCents: Math.round((out / 100 / price(BND, "2030-02-12") + 1) * price(BND, "2030-03-31") * 100),
        }),
      ],
      [row("2030-01-15", B, "contribution", "1.000000", price(BND, "2030-01-15"))],
    );
    const history = (a: ReferencePrices | null) =>
      planHistory({ statements: [s], references: new Map([["SMPL", a], ["BNDX", own("BNDX", BND)]]), ownFrom: null, activityFrom: null, today: "2030-10-01" });
    const h = history(own("SMPL", SMPL));
    assert.equal(h.days.find((d) => d.date === "2030-01-10")!.balanceCents, cents("100.000000", price(SMPL, "2030-01-10")));
    assert.deepEqual(h.notes, []);
    assert.match(history(null).notes.join(), /Sample Index Fund: no statement prints a price/);
  });

  it("counts a split after an exchange, and one after the last statement", () => {
    // A splits 2 for 1 on February 20, after 40 of its 100 old shares were moved, and again on April 10.
    const adjusted = new Map([...SMPL].map(([d, p]) => [d, d < "2030-02-20" ? p / 4 : d < "2030-04-10" ? p / 2 : p]));
    const printed = (d: ISODate) => (d < "2030-02-20" ? 1 : d < "2030-04-10" ? 0.5 : 0.25) * price(SMPL, d);
    const closes = new Map([...adjusted.keys()].map((d) => [d, 0.25 * SMPL.get(d)!]));
    const two = { numerator: 2, denominator: 1 };
    const splitting: ReferencePrices = { symbol: "SMPLX", closes, splits: new Map([["2030-02-20", two], ["2030-04-10", two]]), own: true };
    const day = "2030-02-14";
    const out = cents("40.000000", printed(day));
    const into = toDecimal6((out / 100 / price(BND, day)).toFixed(6));
    const s = statement("2030-01-01", "2030-03-31", [
      fund(A, "SMPLX", { beginningCents: cents("100.000000", printed("2029-12-31")), transfersCents: -out, units: "120.000000", endingCents: cents("120.000000", printed("2030-03-31")) }),
      fund(B, "BNDX", { transfersCents: out, units: into, endingCents: cents(into, price(BND, "2030-03-31")) }),
    ], []);
    const h = planHistory({ statements: [s], references: new Map([["SMPLX", splitting], ["BNDX", refs.get("BNDX")!]]), ownFrom: null, activityFrom: null, today: "2030-04-20" });
    assert.deepEqual([h.problems, h.notes, h.exchanges.map((e) => [e.date, e.how])], [[], [], [[day, "price"]]]);
    assert.deepEqual(h.splits.map((x) => x.date), ["2030-02-20", "2030-04-10"]);
    const a = (d: ISODate) => h.days.find((x) => x.date === d)!.holdings.find((x) => x.fund === "SMPLX")!;
    assert.deepEqual(["2030-02-13", day, "2030-02-20", "2030-04-09", "2030-04-10"].map((d) => Math.round(Number(a(d).units))), [100, 60, 120, 120, 240]);
    assert.ok(Math.abs(a("2030-04-10").valueCents - a("2030-04-09").valueCents) < 300, "the value goes on");
  });

  it("scales a sister fund to the printed prices and measures how closely it follows them", () => {
    const sister: ReferencePrices = { symbol: "SSTR", closes: SMPL, splits: new Map(), own: false };
    const printed = new Map([
      ["2030-01-15", price(SMPL, "2030-01-15") / 2],
      ["2030-03-15", price(SMPL, "2030-03-15") / 2],
    ]);
    assert.equal(referenceFitBps(printed, sister), 0);
    const p = anchoredPrices(printed, sister).priceOn("2030-02-20")!;
    assert.ok(Math.abs(p - price(SMPL, "2030-02-20") / 2) < 1e-9);
    printed.set("2030-02-15", (price(SMPL, "2030-02-15") / 2) * 1.01);
    assert.equal(referenceFitBps(printed, sister), 100);
  });

  it("has no price before a reference's first close", () => {
    const late: ReferencePrices = { symbol: "LATE", closes: new Map([["2030-03-01", 5]]), splits: new Map(), own: true };
    assert.equal(anchoredPrices(new Map([["2030-03-01", 5]]), late).priceOn("2030-02-01"), null);
  });
});

describe("plan helpers", () => {
  const holdings = [
    { key: "AB12", ticker: "AB12", name: "Sample Target 2035 K" },
    { key: "SMPLX", ticker: "SMPLX", name: "Sample Index Fund" },
  ];
  it("continues a fund in the holding with its ticker, else its name, else its own key", () => {
    assert.equal(planSecurityKey({ ticker: "smplx", name: "Other name" }, holdings), "SMPLX");
    assert.equal(planSecurityKey({ ticker: null, name: "Sample  Target 2035 K" }, holdings), "AB12");
    assert.equal(planSecurityKey({ ticker: "OLDFX", name: "Old Fund" }, holdings), "OLDFX");
    assert.equal(planSecurityKey({ ticker: null, name: "Plan Stable Trust" }, holdings), "plan:plan stable trust");
    assert.equal(planFundId({ ticker: null, name: "Plan Stable Trust" }), "name:plan stable trust");
  });

  it("stores rows the way feeds do", () => {
    assert.equal(planActivityType("credit"), "fee");
    assert.equal(planActivityType("capital_gain"), "capital_gain");
    assert.equal(planRowDescription({ kind: "capital_gain", label: "Periodic Capital Gains", fund: "Sample Index Fund", ticker: "SMPLX" }), "CAPITAL GAIN · SMPLX · Periodic Capital Gains");
    assert.equal(planRowDescription({ kind: "contribution", label: "Money In", fund: "Plan Stable Trust", ticker: null }), "CONTRIBUTION · Plan Stable Trust · Money In");
  });
});
