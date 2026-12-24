import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import {
  everydayRate,
  forecastStatus,
  isRecurringTx,
  lowBalanceWarning,
  parseHorizon,
  planCardPayments,
  projectBalance,
  scheduleFromLast,
  usualDay,
  usualDepositsRate,
  type ForecastItem,
} from "@/lib/finance/forecast";
import type { HistoryTx } from "@/lib/finance/recurring";

const item = (date: ISODate, amountCents: number, label = "x"): ForecastItem => ({
  accountId: "chk",
  date,
  amountCents,
  label,
  kind: amountCents < 0 ? "bill" : "income",
  source: "tracked",
  late: false,
});

let seq = 0;
const tx = (date: ISODate, amountCents: number, merchantKey: string | null = "shop", extra: Partial<HistoryTx> = {}): HistoryTx => ({
  id: `t${++seq}`,
  date,
  amountCents,
  accountId: "chk",
  merchantKey,
  payee: merchantKey ?? "",
  categoryId: null,
  ...extra,
});

describe("parseHorizon", () => {
  test("accepts 30, 60 or 90 and defaults to 60", () => {
    assert.equal(parseHorizon("30"), 30);
    assert.equal(parseHorizon("90"), 90);
    assert.equal(parseHorizon("45"), 60);
    assert.equal(parseHorizon(null), 60);
  });
});

describe("projectBalance", () => {
  test("applies items on their day and finds the low point", () => {
    const p = projectBalance({
      startCents: 100_000,
      items: [item("2026-12-10", -150_000, "rent"), item("2026-12-15", 200_000, "pay"), item("2026-12-01", -5_000, "late bill")],
      everyday: null,
      today: "2026-12-06",
      horizonDays: 30,
    });
    assert.equal(p.days.length, 31);
    assert.equal(p.days[0].balanceCents, 95_000); // the late bill counts today
    assert.equal(p.lowCents, -55_000);
    assert.equal(p.lowDate, "2026-12-10");
    assert.equal(p.endCents, 145_000);
    assert.equal(p.inCents, 200_000);
    assert.equal(p.outCents, -155_000);
    assert.equal(p.items[0].date, "2026-12-06");
  });

  test("leaves out items past the horizon", () => {
    const p = projectBalance({ startCents: 0, items: [item("2027-01-20", -1_000)], everyday: null, today: "2026-12-06", horizonDays: 30 });
    assert.equal(p.items.length, 0);
    assert.equal(p.endCents, 0);
  });

  test("spreads everyday spending from tomorrow without losing a cent", () => {
    const p = projectBalance({
      startCents: 10_000,
      items: [],
      everyday: { totalCents: -1_000, days: 90, leftOut: 0 },
      today: "2026-12-06",
      horizonDays: 90,
    });
    assert.equal(p.days[0].balanceCents, 10_000);
    assert.equal(p.endCents, 9_000);
    assert.equal(p.everydayCents, -1_000);
    for (let k = 1; k < p.days.length; k++) assert.ok(p.days[k].balanceCents <= p.days[k - 1].balanceCents);
  });

  test("everyday spending over a shorter horizon is its share", () => {
    const p = projectBalance({ startCents: 0, items: [], everyday: { totalCents: -9_000, days: 90, leftOut: 0 }, today: "2026-12-06", horizonDays: 30 });
    assert.equal(p.everydayCents, -3_000);
    assert.equal(p.endCents, -3_000);
  });
});

describe("lowBalanceWarning", () => {
  const today = "2026-12-06";
  const proj = (start: number, items: ForecastItem[]) => projectBalance({ startCents: start, items, everyday: null, today, horizonDays: 60 });

  test("warns when the balance crosses below the line within the lookahead", () => {
    const w = lowBalanceWarning(proj(50_000, [item("2026-12-12", -45_000)]), 10_000, 14);
    assert.deepEqual(w, { date: "2026-12-12", balanceCents: 5_000, lowCents: 5_000, lowDate: "2026-12-12", overdraft: false });
  });

  test("says when it goes below zero", () => {
    const w = lowBalanceWarning(proj(50_000, [item("2026-12-12", -45_000), item("2026-12-15", -10_000)]), 10_000, 14);
    assert.equal(w?.date, "2026-12-12");
    assert.equal(w?.overdraft, true);
    assert.equal(w?.lowDate, "2026-12-15");
  });

  test("ignores a crossing past the lookahead", () => {
    assert.equal(lowBalanceWarning(proj(50_000, [item("2026-12-30", -45_000)]), 10_000, 14), null);
  });

  test("already below the line: only an overdraft warns", () => {
    assert.equal(lowBalanceWarning(proj(5_000, [item("2026-12-12", -1_000)]), 10_000, 14), null);
    const w = lowBalanceWarning(proj(5_000, [item("2026-12-12", -6_000)]), 10_000, 14);
    assert.equal(w?.overdraft, true);
    assert.equal(w?.balanceCents, -1_000);
  });

  test("already overdrawn: no warning", () => {
    assert.equal(lowBalanceWarning(proj(-5_000, [item("2026-12-12", -6_000)]), 10_000, 14), null);
  });

  test("status over the horizon", () => {
    assert.equal(forecastStatus(proj(50_000, []), 10_000), "ok");
    assert.equal(forecastStatus(proj(50_000, [item("2026-12-30", -45_000)]), 10_000), "low");
    assert.equal(forecastStatus(proj(50_000, [item("2026-12-30", -55_000)]), 10_000), "overdraft");
  });
});

describe("scheduleFromLast", () => {
  test("projects forward from the last time it came through", () => {
    assert.deepEqual(scheduleFromLast({ frequency: "monthly", anchorDate: "2026-11-20", lastDate: "2026-11-20" }, "2026-12-06", "2027-02-04"), [
      { date: "2026-12-20", late: false },
      { date: "2027-01-20", late: false },
    ]);
  });

  test("a few days late is counted today; further back is skipped", () => {
    assert.deepEqual(scheduleFromLast({ frequency: "monthly", anchorDate: "2026-11-03", lastDate: "2026-11-03" }, "2026-12-06", "2026-12-31"), [{ date: "2026-12-06", late: true }]);
    assert.deepEqual(scheduleFromLast({ frequency: "monthly", anchorDate: "2026-10-25", lastDate: "2026-10-25" }, "2026-12-06", "2026-12-31"), [{ date: "2026-12-25", late: false }]);
  });
});

describe("scheduleFromLast, every week or two", () => {
  test("keeps the schedule's own days, not the last date a weekend moved", () => {
    // Paid Friday July 31 for Saturday the 1st.
    const p = { frequency: "semimonthly" as const, anchorDate: "2026-07-01", lastDate: "2026-07-31" };
    assert.deepEqual(scheduleFromLast(p, "2026-07-31", "2026-09-05").map((x) => x.date), ["2026-08-15", "2026-09-01"]);
  });
});

describe("usualDay", () => {
  test("the middle day, with the month's end next to its start", () => {
    assert.deepEqual([[20, 21, 19], [31, 1, 30, 1], [30, 1, 2], [28, 1, 31, 30], [5], [3, 3]].map(usualDay), [20, 1, 1, 31, 5, 3]);
  });
});

describe("planCardPayments", () => {
  const monthly = (dates: ISODate[], amount: number) => dates.map((date) => ({ date, amountCents: amount }));

  test("pays the balance owed on the usual day, then the average", () => {
    const payments = monthly(["2026-09-20", "2026-10-21", "2026-11-19"], -60_000);
    const plan = planCardPayments({ payments, owedCents: 82_500, today: "2026-12-06", end: "2027-02-04" });
    assert.deepEqual(plan, [
      { date: "2026-12-20", amountCents: -82_500, late: false, basis: "owed" },
      { date: "2027-01-20", amountCents: -60_000, late: false, basis: "average" },
    ]);
  });

  test("a card paid around the turn of the month is planned there, not in the middle", () => {
    const payments = monthly(["2026-08-31", "2026-10-01", "2026-10-30", "2026-12-01"], -40_000);
    const plan = planCardPayments({ payments, owedCents: null, today: "2026-12-10", end: "2027-02-10" });
    assert.deepEqual(plan.map((p) => [p.date, p.amountCents]), [["2027-01-01", -40_000], ["2027-02-01", -40_000]]);
  });

  test("without a known balance, every payment is the average", () => {
    const payments = [...monthly(["2026-09-20", "2026-10-20"], -30_000), ...monthly(["2026-11-20"], -90_000)];
    const plan = planCardPayments({ payments, owedCents: null, today: "2026-12-06", end: "2026-12-31" });
    assert.deepEqual(plan, [{ date: "2026-12-20", amountCents: -50_000, late: false, basis: "average" }]);
  });

  test("a cycle already paid early is skipped", () => {
    const payments = monthly(["2026-10-20", "2026-11-20", "2026-12-15"], -40_000);
    const plan = planCardPayments({ payments, owedCents: null, today: "2026-12-17", end: "2027-01-31" });
    assert.deepEqual(plan.map((p) => p.date), ["2027-01-20"]);
  });

  test("a payment a few days overdue is counted today", () => {
    const payments = monthly(["2026-10-03", "2026-11-03"], -40_000);
    const plan = planCardPayments({ payments, owedCents: 25_000, today: "2026-12-06", end: "2027-01-10" });
    assert.deepEqual(plan, [
      { date: "2026-12-06", amountCents: -25_000, late: true, basis: "owed" },
      { date: "2027-01-03", amountCents: -40_000, late: false, basis: "average" },
    ]);
  });

  test("a newer card averages only the months it has been paid", () => {
    const payments = monthly(["2026-10-20", "2026-11-20"], -30_000);
    const plan = planCardPayments({ payments, owedCents: null, today: "2026-12-06", end: "2026-12-31" });
    assert.equal(plan[0].amountCents, -30_000);
  });

  test("a skipped month counts as zero in the average", () => {
    const payments = monthly(["2026-09-20", "2026-11-20"], -30_000);
    const plan = planCardPayments({ payments, owedCents: null, today: "2026-12-06", end: "2026-12-31" });
    assert.equal(plan[0].amountCents, -20_000);
  });

  test("a balance far above the usual payments is carried: the average is planned", () => {
    const payments = monthly(["2026-09-20", "2026-10-20", "2026-11-20"], -20_000);
    assert.deepEqual(planCardPayments({ payments, owedCents: 40_000, today: "2026-12-06", end: "2026-12-31" })[0], {
      date: "2026-12-20",
      amountCents: -40_000,
      late: false,
      basis: "owed",
    });
    assert.deepEqual(planCardPayments({ payments, owedCents: 40_001, today: "2026-12-06", end: "2026-12-31" })[0], {
      date: "2026-12-20",
      amountCents: -20_000,
      late: false,
      basis: "average",
    });
  });

  test("nothing owed: the first payment is dropped", () => {
    const plan = planCardPayments({ payments: monthly(["2026-11-20"], -30_000), owedCents: 0, today: "2026-12-06", end: "2027-01-31" });
    assert.deepEqual(plan.map((p) => [p.date, p.basis]), [["2027-01-20", "average"]]);
  });

  test("a card no longer paid from here is not planned", () => {
    assert.deepEqual(planCardPayments({ payments: monthly(["2026-09-20"], -30_000), owedCents: 10_000, today: "2026-12-06", end: "2027-01-31" }), []);
  });
});

describe("everydayRate", () => {
  const today = "2026-12-06";

  test("sums non-recurring outflows over 90 days, leaving out one-offs and transfers", () => {
    const history = [
      tx(addDays(today, -10), -4_500, "grocer"),
      tx(addDays(today, -40), -2_500, "cafe"),
      tx(addDays(today, -20), -150_000, "car dealer"),
      tx(addDays(today, -15), -9_999, "streamco"),
      tx(addDays(today, -5), -50_000, "savings", { isTransfer: true }),
      tx(addDays(today, -3), 200_000, "payroll"),
      tx(addDays(today, -100), -7_000, "old"),
    ];
    const rate = everydayRate(history, [{ accountId: "chk", merchantKey: "streamco", amountCents: -9_999, amountToleranceBps: 1000 }], "2025-01-01", today);
    assert.deepEqual(rate, { totalCents: -7_000, days: 90, leftOut: 1 });
  });

  test("uses the history it has, but needs a month of it", () => {
    assert.equal(everydayRate([], [], addDays(today, -20), today), null);
    assert.equal(everydayRate([], [], null, today), null);
    assert.equal(everydayRate([tx(addDays(today, -2), -1_000)], [], addDays(today, -45), today)?.days, 45);
  });
});

describe("usualDepositsRate", () => {
  const today = "2026-12-06";

  test("sums irregular deposits that nothing else accounts for", () => {
    const history = [
      tx(addDays(today, -5), 60_000, "client a"),
      tx(addDays(today, -33), 100_000, "client b"),
      tx(addDays(today, -61), 90_000, "client a"),
      tx(addDays(today, -12), 250_000, "payroll"),
      tx(addDays(today, -20), 30_000, "checking", { isTransfer: true }),
      tx(addDays(today, -40), -5_000, "shop"),
      tx(addDays(today, -95), 80_000, "client a"),
    ];
    const rate = usualDepositsRate(history, [{ accountId: "chk", merchantKey: "payroll", amountCents: 250_000, amountToleranceBps: 1000 }], "2025-01-01", today);
    assert.deepEqual(rate, { totalCents: 250_000, days: 90, leftOut: 0 }); // 100,000 is exactly 40%: kept
  });

  test("leaves out the largest deposit only when it alone is over 40% of them", () => {
    const small = [10_000, 12_000, 8_000, 20_000].map((a, i) => tx(addDays(today, -10 - i * 15), a, "gig"));
    const bonus = tx(addDays(today, -3), 40_000, "bonus");
    assert.deepEqual(usualDepositsRate([...small, bonus], [], "2025-01-01", today), { totalCents: 50_000, days: 90, leftOut: 1 });
    const fair = tx(addDays(today, -3), 30_000, "bonus");
    assert.deepEqual(usualDepositsRate([...small, fair], [], "2025-01-01", today), { totalCents: 80_000, days: 90, leftOut: 0 });
  });

  test("needs three deposits and a month of history", () => {
    assert.equal(usualDepositsRate([tx(addDays(today, -3), 5_000), tx(addDays(today, -9), 5_000)], [], "2025-01-01", today), null);
    const three = [3, 9, 15].map((d) => tx(addDays(today, -d), 5_000));
    assert.equal(usualDepositsRate(three, [], addDays(today, -20), today), null);
    assert.equal(usualDepositsRate(three, [], addDays(today, -60), today)?.days, 60);
  });

  test("spreads into the projection beside everyday spending", () => {
    const p = projectBalance({
      startCents: 0,
      items: [],
      everyday: { totalCents: -9_000, days: 90, leftOut: 0 },
      deposits: { totalCents: 4_500, days: 90, leftOut: 0 },
      today,
      horizonDays: 90,
    });
    assert.equal(p.everydayCents, -9_000);
    assert.equal(p.depositsCents, 4_500);
    assert.equal(p.endCents, -4_500);
  });
});

describe("isRecurringTx", () => {
  test("matches by account, related merchant and amount", () => {
    const r = [{ accountId: "chk", merchantKey: "pg&e", amountCents: -12_000, amountToleranceBps: 2500 }];
    assert.equal(isRecurringTx(tx("2026-11-01", -13_500, "pg&e"), r), true);
    assert.equal(isRecurringTx(tx("2026-11-01", -30_000, "pg&e"), r), false);
    assert.equal(isRecurringTx(tx("2026-11-01", -13_500, "pg&e", { accountId: "sav" }), r), false);
    assert.equal(isRecurringTx(tx("2026-11-01", 13_500, "pg&e"), r), false);
    assert.equal(isRecurringTx(tx("2026-11-01", -13_500, "pg&e", { accountId: "sav" }), [{ ...r[0], accountId: null }]), true);
  });
});
