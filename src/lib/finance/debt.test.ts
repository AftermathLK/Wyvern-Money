import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  amortizationByYear,
  comparePlans,
  debtOf,
  defaultDebtKind,
  formatApr,
  formatMonths,
  monthlyInterest,
  parseApr,
  payoffOrder,
  paymentCoversInterest,
  rateFor,
  simulatePlan,
  type PlanDebt,
} from "./debt";

// Synthetic debts only.
const MORTGAGE: PlanDebt = { id: "m", balanceCents: 20_000_000, aprMilli: 6000, paymentCents: 119_910 };
const CARD_A: PlanDebt = { id: "a", balanceCents: 500_000, aprMilli: 24_990, paymentCents: 15_000 };
const CARD_B: PlanDebt = { id: "b", balanceCents: 150_000, aprMilli: 18_000, paymentCents: 5_000 };
const LOAN_C: PlanDebt = { id: "c", balanceCents: 1_200_000, aprMilli: 6_500, paymentCents: 30_000 };

describe("rates", () => {
  test("parseApr takes up to three decimals and an optional % sign", () => {
    assert.equal(parseApr("6.875"), 6875);
    assert.equal(parseApr(" 24.99 % "), 24_990);
    assert.equal(parseApr("0"), 0);
    assert.equal(parseApr("7."), 7000);
    assert.equal(parseApr("100"), 100_000);
    assert.equal(parseApr("100.001"), null);
    assert.equal(parseApr("1.2345"), null);
    assert.equal(parseApr("-3"), null);
    assert.equal(parseApr("abc"), null);
    assert.equal(parseApr(""), null);
  });

  test("formatApr trims trailing zeros", () => {
    assert.equal(formatApr(6875), "6.875%");
    assert.equal(formatApr(24_990), "24.99%");
    assert.equal(formatApr(5000), "5%");
    assert.equal(formatApr(0), "0%");
    assert.equal(formatApr(50), "0.05%");
  });

  test("monthly interest is APR / 12, rounded half away from zero", () => {
    assert.equal(monthlyInterest(20_000_000, 6000), 100_000);
    assert.equal(monthlyInterest(100, 6000), 1); // 0.5 cent rounds up
    assert.equal(monthlyInterest(99, 6000), 0); // 0.495 cent rounds down
    assert.equal(monthlyInterest(0, 24_990), 0);
    assert.equal(monthlyInterest(-500, 24_990), 0);
    assert.equal(monthlyInterest(500_000, 0), 0);
  });

  test("an intro rate applies through its last month", () => {
    const d: PlanDebt = { ...CARD_A, introAprMilli: 0, introThrough: "2027-03" };
    assert.equal(rateFor(d, "2027-03"), 0);
    assert.equal(rateFor(d, "2027-04"), 24_990);
    assert.equal(rateFor(CARD_A, "2027-01"), 24_990);
  });

  test("a payment that doesn't beat the interest is flagged", () => {
    assert.equal(paymentCoversInterest(MORTGAGE), true);
    assert.equal(paymentCoversInterest({ ...MORTGAGE, paymentCents: 100_000 }), false);
  });
});

describe("simulatePlan", () => {
  test("a 30-year mortgage pays off in exactly 360 payments, its last one folding in the rounding cents", () => {
    const r = simulatePlan([MORTGAGE], { order: ["m"] }, "2027-01");
    const [o] = r.debts;
    assert.equal(o.months, 360);
    assert.equal(o.payoffMonth, "2056-12");
    assert.equal(r.debtFreeMonth, "2056-12");
    // The textbook figure (unrounded payment) is $231,676.38.
    assert.equal(o.interestCents, 23_167_704);
    assert.equal(o.paidCents, MORTGAGE.balanceCents + o.interestCents);
    assert.equal(r.months.at(-1)!.debts[0].paidCents, 120_014);
    assert.equal(r.months.at(-1)!.owedCents, 0);
  });

  test("extra principal shortens the loan and saves interest", () => {
    const base = simulatePlan([MORTGAGE], { order: ["m"] }, "2027-01");
    const extra = simulatePlan([MORTGAGE], { order: ["m"], extraCents: 20_000 }, "2027-01");
    assert.equal(extra.debts[0].months, 252);
    assert.equal(extra.debts[0].payoffMonth, "2047-12");
    assert.ok(extra.totalInterestCents < base.totalInterestCents - 7_900_000);
    assert.equal(extra.debts[0].paidCents, MORTGAGE.balanceCents + extra.debts[0].interestCents);
  });

  test("a payment below the interest never pays off and stops once it runs away", () => {
    const r = simulatePlan([{ id: "x", balanceCents: 100_000, aprMilli: 30_000, paymentCents: 1_000 }], { order: null }, "2027-01");
    assert.equal(r.debtFreeMonth, null);
    assert.equal(r.debts[0].payoffMonth, null);
    assert.ok(r.months.length < 600);
    assert.ok(r.months.at(-1)!.owedCents <= 10 * 100_000 + 50_000);
  });

  test("a payment that only covers the interest runs to the 50-year cap", () => {
    const r = simulatePlan([{ id: "x", balanceCents: 120_000, aprMilli: 12_000, paymentCents: 1_200 }], { order: null }, "2027-01");
    assert.equal(r.months.length, 600);
    assert.equal(r.debtFreeMonth, null);
    assert.equal(r.months.at(-1)!.owedCents, 120_000);
  });

  test("a debt with no payment and no extra never pays off", () => {
    const r = simulatePlan([{ id: "x", balanceCents: 50_000, aprMilli: 0, paymentCents: 0 }], { order: null }, "2027-01", 24);
    assert.equal(r.debtFreeMonth, null);
    assert.equal(r.months.length, 24);
    assert.equal(r.totalPaidCents, 0);
  });

  test("nothing owed is already paid off", () => {
    const r = simulatePlan([{ ...CARD_B, balanceCents: 0 }], { order: ["b"] }, "2027-01");
    assert.equal(r.months.length, 0);
    assert.equal(r.debts[0].months, 0);
    assert.equal(r.debtFreeMonth, null);
  });

  test("the whole budget goes out every month but the last, rolling freed payments over", () => {
    const debts = [CARD_A, CARD_B, LOAN_C];
    const budget = 15_000 + 5_000 + 30_000 + 20_000;
    const r = simulatePlan(debts, { order: payoffOrder(debts, "avalanche"), extraCents: 20_000 }, "2027-01");
    for (const m of r.months.slice(0, -1)) assert.equal(m.paidCents, budget, m.month);
    assert.ok(r.months.at(-1)!.paidCents <= budget);
    for (const [i, d] of debts.entries()) assert.equal(r.debts[i].paidCents, d.balanceCents + r.debts[i].interestCents);
  });

  test("a one-time payment goes to the first debt in the order with the first month's payments", () => {
    const r = simulatePlan([CARD_A, CARD_B], { order: ["b", "a"], lumpCents: 100_000 }, "2027-01");
    const first = r.months[0];
    assert.equal(first.debts[1].paidCents, 5_000 + 100_000);
    assert.equal(first.debts[0].paidCents, 15_000);
    assert.equal(r.months[1].paidCents, 20_000);
  });

  test("minimums only ignores extra, one-time payments and rollover", () => {
    const r = simulatePlan([CARD_A, CARD_B], { order: null, extraCents: 50_000, lumpCents: 100_000 }, "2027-01");
    assert.equal(r.order.length, 0);
    assert.equal(r.months[0].paidCents, 20_000);
    const bDone = r.debts[1].months!;
    assert.equal(r.months[bDone].paidCents, 15_000); // B's payment doesn't move to A
  });

  test("a later one-time payment goes out in its own month, into the order", () => {
    const r = simulatePlan([CARD_A, CARD_B], { order: ["b", "a"], lumps: [{ month: "2027-03", cents: 40_000, debtId: null }] }, "2027-01");
    assert.equal(r.months[0].paidCents, 20_000);
    assert.equal(r.months[1].paidCents, 20_000);
    assert.equal(r.months[2].debts[1].paidCents, 5_000 + 40_000);
    assert.equal(r.months[3].paidCents, 20_000);
  });

  test("one for a debt goes to it whatever the order; what it doesn't need moves on", () => {
    const at = (cents: number) => simulatePlan([CARD_A, CARD_B], { order: ["a", "b"], lumps: [{ month: "2027-01", cents, debtId: "b" }] }, "2027-01").months[0];
    assert.equal(at(40_000).debts[1].paidCents, 45_000);
    assert.equal(at(40_000).debts[0].paidCents, 15_000);
    // B owes 150,000 plus a month's interest: the rest goes to A.
    const all = at(200_000);
    assert.equal(all.debts[1].balanceCents, 0);
    assert.equal(all.paidCents, 20_000 + 200_000);
  });

  test("one due before the first month is paid with it; one for a debt that isn't here is left out", () => {
    const r = simulatePlan([CARD_A], { order: ["a"], lumps: [{ month: "2026-12", cents: 10_000, debtId: null }, { month: "2027-01", cents: 99_000, debtId: "gone" }] }, "2027-01");
    assert.equal(r.months[0].paidCents, 25_000);
    assert.equal(r.months[1].paidCents, 15_000);
  });

  test("minimums only ignores them, and the comparison hands them to both strategies", () => {
    const lumps = [{ month: "2027-03", cents: 100_000, debtId: null }];
    const r = simulatePlan([CARD_A], { order: null, lumps }, "2027-01");
    assert.equal(r.months[2].paidCents, 15_000);
    const bare = comparePlans([CARD_A, CARD_B], 0, 0, "2027-01");
    const c = comparePlans([CARD_A, CARD_B], 0, 0, "2027-01", lumps);
    assert.equal(c.minimums.totalInterestCents, bare.minimums.totalInterestCents);
    assert.ok(c.avalanche.totalInterestCents < bare.avalanche.totalInterestCents);
    assert.ok(c.snowball.months.length < bare.snowball.months.length);
  });

  test("an intro rate charges nothing through its last month", () => {
    const d: PlanDebt = { ...CARD_A, introAprMilli: 0, introThrough: "2027-06" };
    const r = simulatePlan([d], { order: null }, "2027-01");
    for (const m of r.months.slice(0, 6)) assert.equal(m.interestCents, 0, m.month);
    assert.ok(r.months[6].interestCents > 0);
    assert.equal(r.months[5].owedCents, 500_000 - 6 * 15_000);
  });

  test("unknown ids in the order are ignored", () => {
    const r = simulatePlan([CARD_B], { order: ["nope", "b"], extraCents: 1_000 }, "2027-01");
    assert.deepEqual(r.order, ["b"]);
    assert.equal(r.months[0].paidCents, 6_000);
  });
});

describe("strategies", () => {
  test("avalanche orders by APR, snowball by balance", () => {
    const debts = [CARD_A, CARD_B, LOAN_C];
    assert.deepEqual(payoffOrder(debts, "avalanche"), ["a", "b", "c"]);
    assert.deepEqual(payoffOrder(debts, "snowball"), ["b", "a", "c"]);
  });

  test("ties fall to the other measure, then the id", () => {
    const x: PlanDebt = { id: "x", balanceCents: 1_000, aprMilli: 5_000, paymentCents: 100 };
    const y: PlanDebt = { id: "y", balanceCents: 1_000, aprMilli: 9_000, paymentCents: 100 };
    const z: PlanDebt = { id: "z", balanceCents: 500, aprMilli: 9_000, paymentCents: 100 };
    assert.deepEqual(payoffOrder([x, y, z], "avalanche"), ["z", "y", "x"]);
    assert.deepEqual(payoffOrder([x, y, z], "snowball"), ["z", "y", "x"]);
    assert.deepEqual(payoffOrder([{ ...x, id: "q" }, x], "snowball"), ["q", "x"]);
  });

  test("avalanche pays the least interest; both beat minimums only", () => {
    const c = comparePlans([CARD_A, CARD_B, LOAN_C], 20_000, 0, "2027-01");
    assert.equal(c.minimums.debtFreeMonth, "2031-10");
    assert.equal(c.avalanche.debtFreeMonth, "2029-07");
    assert.equal(c.snowball.debtFreeMonth, "2029-07");
    assert.equal(c.avalanche.totalInterestCents, 260_666);
    assert.equal(c.snowball.totalInterestCents, 273_838);
    assert.equal(c.minimums.totalInterestCents, 569_152);
    // Snowball's quick win: the smallest debt goes first.
    assert.equal(c.snowball.debts[1].payoffMonth, "2027-07");
    assert.equal(c.avalanche.debts[0].payoffMonth, "2028-06");
  });
});

describe("amortizationByYear", () => {
  test("years add up to the plan", () => {
    const r = simulatePlan([MORTGAGE], { order: ["m"] }, "2027-01");
    const years = amortizationByYear(r);
    assert.equal(years.length, 30);
    assert.equal(years[0].year, 2027);
    assert.equal(years[0].paidCents, 12 * 119_910);
    assert.equal(years[0].endBalanceCents, 19_754_399);
    assert.equal(
      years.reduce((s, y) => s + y.principalCents, 0),
      MORTGAGE.balanceCents,
    );
    assert.equal(
      years.reduce((s, y) => s + y.paidCents, 0),
      r.totalPaidCents,
    );
    assert.equal(years.at(-1)!.endBalanceCents, 0);
  });
});

describe("details", () => {
  test("debtOf reads valid details and ignores the rest", () => {
    assert.deepEqual(debtOf({ debt: { kind: "card", aprMilli: 24_990, paymentCents: 3_500 }, orgDomain: "x" }), {
      kind: "card",
      aprMilli: 24_990,
      paymentCents: 3_500,
    });
    assert.equal(debtOf({}), null);
    assert.equal(debtOf(null), null);
    assert.equal(debtOf({ debt: { kind: "card", aprMilli: 1.5, paymentCents: 3_500 } }), null);
    assert.equal(debtOf({ debt: { kind: "boat", aprMilli: 1_500, paymentCents: 3_500 } }), null);
    assert.equal(debtOf({ debt: { kind: "card", aprMilli: 100_001, paymentCents: 3_500 } }), null);
    assert.equal(debtOf({ debt: { kind: "card", aprMilli: 0, paymentCents: 0, introThrough: "2027-13" } }), null);
  });

  test("the default kind follows the account", () => {
    assert.equal(defaultDebtKind("credit_card", null), "card");
    assert.equal(defaultDebtKind("loan", "mortgage"), "mortgage");
    assert.equal(defaultDebtKind("loan", "home equity"), "heloc");
    assert.equal(defaultDebtKind("loan", "Line of Credit"), "heloc");
    assert.equal(defaultDebtKind("loan", "Auto Loan"), "auto");
    assert.equal(defaultDebtKind("loan", "student"), "student");
    assert.equal(defaultDebtKind("loan", null), "other");
    assert.equal(defaultDebtKind("other_liability", null), "other");
    // No subtype from the feed: the name decides; the subtype wins when both say something.
    assert.equal(defaultDebtKind("loan", null, "HELOC 1234"), "heloc");
    assert.equal(defaultDebtKind("loan", null, "Auto Loan"), "auto");
    assert.equal(defaultDebtKind("loan", null, "Mortgage 0001"), "mortgage");
    assert.equal(defaultDebtKind("loan", "student", "Mortgage"), "student");
    assert.equal(defaultDebtKind("loan", null, "Personal Loan"), "personal");
    assert.equal(defaultDebtKind("loan", null, "Jordan personal"), "other");
    assert.equal(defaultDebtKind("loan", null, "Autopay account"), "other");
  });

  test("formatMonths", () => {
    assert.equal(formatMonths(0), "now");
    assert.equal(formatMonths(1), "1 month");
    assert.equal(formatMonths(12), "1 year");
    assert.equal(formatMonths(27), "2 years 3 months");
  });
});
