import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cardDetailsOf, cardTotals, cardUseBps, cashBuffer, lastClosing, nextClosing, owedOn, usualClosingDay } from "./cards";

describe("cards: use", () => {
  it("what's owed over the limit; a credit balance owes nothing", () => {
    // $1,234.56 of $5,000 = 24.69%.
    assert.equal(cardUseBps(owedOn(-123456), 500000), 2469);
    assert.equal(owedOn(2500), 0);
    assert.equal(cardUseBps(0, 500000), 0);
    assert.equal(cardUseBps(5000, null), null);
  });

  it("totals count only cards with a limit in the use, every card in what's owed", () => {
    // $1,500 of $5,000 and $500 of $2,000 = $2,000 of $7,000 = 28.57%; the third has no limit.
    const t = cardTotals([
      { owedCents: 150000, limitCents: 500000 },
      { owedCents: 50000, limitCents: 200000 },
      { owedCents: 30000, limitCents: null },
    ]);
    assert.deepEqual(t, { owedCents: 230000, owedWithLimitCents: 200000, limitCents: 700000, useBps: 2857, withoutLimit: 1 });
    assert.equal(cardTotals([{ owedCents: 100, limitCents: null }]).useBps, null);
  });

  it("typed details are read back only when they make sense", () => {
    assert.deepEqual(cardDetailsOf({ card: { limitCents: 300000, closingDay: 21 } }), { limitCents: 300000, closingDay: 21 });
    assert.equal(cardDetailsOf({ card: { limitCents: -5, closingDay: 21 } }), null);
    assert.equal(cardDetailsOf({ card: { limitCents: null, closingDay: 32 } }), null);
    assert.equal(cardDetailsOf({}), null);
  });
});

describe("cards: closing dates", () => {
  it("the most common day, a tie going to the latest statement, month ends as 31", () => {
    assert.equal(usualClosingDay(["2026-08-21", "2026-09-22", "2026-10-21", "2026-11-21"]), 21);
    assert.equal(usualClosingDay(["2026-09-20", "2026-10-21"]), 21);
    assert.equal(usualClosingDay(["2026-09-30", "2026-10-31", "2026-02-28"]), 31);
    assert.equal(usualClosingDay([]), null);
  });

  it("the last one on or before a day, across months and years", () => {
    assert.equal(lastClosing(21, "2026-11-21"), "2026-11-21");
    assert.equal(lastClosing(21, "2026-11-20"), "2026-10-21");
    assert.equal(lastClosing(31, "2026-03-30"), "2026-02-28");
    assert.equal(lastClosing(31, "2026-02-28"), "2026-02-28");
    assert.equal(lastClosing(25, "2026-01-03"), "2025-12-25");
  });

  it("the next one on or after today, a short month closing on its last day", () => {
    assert.equal(nextClosing(21, "2026-11-10"), "2026-11-21");
    assert.equal(nextClosing(21, "2026-11-21"), "2026-11-21");
    assert.equal(nextClosing(21, "2026-11-22"), "2026-12-21");
    assert.equal(nextClosing(31, "2027-02-05"), "2027-02-28");
    assert.equal(nextClosing(30, "2026-12-31"), "2027-01-30");
  });
});

describe("cards: cash buffer", () => {
  it("cash minus what's owed, in days of usual spending", () => {
    // $8,000 cash − $2,300 owed = $5,700; $9,000 over 90 days = $100 a day → 57 days.
    assert.deepEqual(cashBuffer({ cashCents: 800000, owedCents: 230000, spendCents: 900000, spanDays: 90 }), {
      leftCents: 570000,
      dailyCents: 10000,
      days: 57,
    });
    // Owing more than the cash: no days left.
    assert.deepEqual(cashBuffer({ cashCents: 100000, owedCents: 230000, spendCents: 900000, spanDays: 90 }), {
      leftCents: -130000,
      dailyCents: 10000,
      days: 0,
    });
    // No spending to measure by.
    assert.equal(cashBuffer({ cashCents: 100000, owedCents: 0, spendCents: 0, spanDays: 90 }).days, null);
  });
});
