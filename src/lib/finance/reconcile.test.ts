import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultPeriod,
  difference,
  monthBefore,
  nextMonthSameDay,
  openingFromPrevious,
  periodProblem,
  preTicked,
  previousMonthSameDay,
  printedToStored,
  rowPlace,
  storedToPrinted,
  waitingBefore,
  type StatementRow,
} from "./reconcile";

describe("reconcile: balances as printed", () => {
  it("a card's printed balance is what's owed; stored, it's negative", () => {
    assert.equal(printedToStored(50000, "credit_card"), -50000);
    // A credit balance printed as −$12.00 is money the card holds for you.
    assert.equal(printedToStored(-1200, "credit_card"), 1200);
    assert.equal(printedToStored(123456, "checking"), 123456);
    assert.equal(Object.is(printedToStored(0, "credit_card"), -0), false);
    assert.equal(storedToPrinted(-50000, "credit_card"), 50000);
  });

  it("the difference is what the ticked rows leave unexplained", () => {
    // Checking: opened $1,000.00, closed $1,250.00; ticked +$500.00 pay, −$200.00 rent, −$50.00 groceries.
    assert.equal(difference(100000, 125000, [50000, -20000, -5000]), 0);
    // One grocery run not ticked yet: $50.00 short.
    assert.equal(difference(100000, 125000, [50000, -20000]), -5000);
    // Card: owed $300.00 → $420.50 (stored −30000 → −42050); purchases −$150.50, payment +$30.00.
    assert.equal(difference(-30000, -42050, [-15050, 3000]), 0);
    assert.equal(difference(0, 0, []), 0);
  });
});

describe("reconcile: periods", () => {
  it("the next closing is the same day next month, short months clamped, month ends kept", () => {
    assert.equal(nextMonthSameDay("2026-11-21"), "2026-12-21");
    assert.equal(nextMonthSameDay("2026-12-21"), "2027-01-21");
    assert.equal(nextMonthSameDay("2026-01-30"), "2026-02-28");
    assert.equal(nextMonthSameDay("2026-01-31"), "2026-02-28");
    assert.equal(nextMonthSameDay("2026-02-28"), "2026-03-31");
    assert.equal(nextMonthSameDay("2028-01-31"), "2028-02-29");
    assert.equal(nextMonthSameDay("2026-04-30"), "2026-05-31");
  });

  it("a new statement follows the last one, or covers last month", () => {
    assert.deepEqual(defaultPeriod("2026-10-21", "2026-12-12"), { periodStart: "2026-10-22", closingDate: "2026-11-21" });
    // Never past today.
    assert.deepEqual(defaultPeriod("2026-11-21", "2026-12-12"), { periodStart: "2026-11-22", closingDate: "2026-12-12" });
    assert.deepEqual(defaultPeriod(null, "2026-12-12"), { periodStart: "2026-11-01", closingDate: "2026-11-30" });
    assert.deepEqual(defaultPeriod(null, "2027-01-03"), { periodStart: "2026-12-01", closingDate: "2026-12-31" });
  });

  it("dates that can't make a statement are named", () => {
    const today = "2026-12-12";
    assert.equal(periodProblem({ periodStart: "2026-11-01", closingDate: "2026-11-30", today, lastClosing: null }), null);
    assert.match(periodProblem({ periodStart: "2026-12-01", closingDate: "2026-12-13", today, lastClosing: null })!, /future/);
    assert.match(periodProblem({ periodStart: "2026-12-01", closingDate: "2026-11-30", today, lastClosing: null })!, /starts after/);
    assert.match(periodProblem({ periodStart: "2025-11-29", closingDate: "2026-11-30", today, lastClosing: null })!, /year/);
    assert.equal(periodProblem({ periodStart: "2025-12-01", closingDate: "2026-11-30", today, lastClosing: null }), null);
    assert.match(periodProblem({ periodStart: "2026-11-01", closingDate: "2026-10-31", today, lastClosing: "2026-10-31" })!, /starts after/);
    assert.match(periodProblem({ periodStart: "2026-11-01", closingDate: "2026-11-30", today, lastClosing: "2026-11-30" })!, /close after/);
    assert.match(periodProblem({ periodStart: "2026-10-31", closingDate: "2026-11-30", today, lastClosing: "2026-10-31" })!, /day after/);
    // A gap isn't allowed either: the skipped days belong in this one.
    assert.match(periodProblem({ periodStart: "2026-11-05", closingDate: "2026-11-30", today, lastClosing: "2026-10-31" })!, /day after/);
    assert.equal(periodProblem({ periodStart: "2026-11-01", closingDate: "2026-11-30", today, lastClosing: "2026-10-31" }), null);
  });

  it("rows sit before, in or after the period", () => {
    assert.equal(rowPlace("2026-10-31", "2026-11-01", "2026-11-30"), "before");
    assert.equal(rowPlace("2026-11-01", "2026-11-01", "2026-11-30"), "in");
    assert.equal(rowPlace("2026-11-30", "2026-11-01", "2026-11-30"), "in");
    assert.equal(rowPlace("2026-12-01", "2026-11-01", "2026-11-30"), "after");
  });

  it("opens with the period's posted rows ticked, and a PDF statement's own rows wherever they fall", () => {
    const row = (id: string, date: string, extra: Partial<StatementRow> = {}): StatementRow => ({
      id,
      date,
      amountCents: -1000,
      pending: false,
      batchId: null,
      pdfClosing: null,
      ...extra,
    });
    const rows = [
      row("before", "2026-10-25"),
      row("in", "2026-11-03"),
      row("pending", "2026-11-04", { pending: true }),
      // Listed on October's PDF statement (it closed Oct 31): not this one's.
      row("other-pdf", "2026-11-01", { batchId: "b-oct", pdfClosing: "2026-10-31" }),
      // This PDF's rows: one printed on its purchase date, before the period.
      row("this-pdf-early", "2026-10-29", { batchId: "b-nov", pdfClosing: "2026-11-30" }),
      row("this-pdf", "2026-11-12", { batchId: "b-nov", pdfClosing: "2026-11-30" }),
      row("after", "2026-12-02"),
    ];
    const period = { periodStart: "2026-11-01", closingDate: "2026-11-30" };
    assert.deepEqual(preTicked(rows, { ...period, batchId: null }), ["in", "this-pdf"]);
    assert.deepEqual(preTicked(rows, { ...period, batchId: "b-nov" }), ["in", "this-pdf-early", "this-pdf"]);
  });
});

describe("reconcile: PDF statements lock in order", () => {
  const closings = ["2026-11-26", "2026-10-26", "2026-12-26"];
  it("a newer one waits for the oldest that isn't locked", () => {
    assert.equal(waitingBefore(closings, null, "2026-11-26"), "2026-10-26");
    assert.equal(waitingBefore(closings, null, "2026-12-26"), "2026-10-26");
    assert.equal(waitingBefore(closings, null, "2026-10-26"), null);
  });
  it("ones at or before the last locked statement don't count", () => {
    assert.equal(waitingBefore(closings, "2026-10-26", "2026-11-26"), null);
    assert.equal(waitingBefore(closings, "2026-10-26", "2026-12-26"), "2026-11-26");
  });
});

describe("reconcile: a statement's start when nothing says", () => {
  it("the same day a month earlier, shortened to that month's end", () => {
    assert.equal(previousMonthSameDay("2024-09-26"), "2024-08-26");
    assert.equal(previousMonthSameDay("2025-01-15"), "2024-12-15");
    assert.equal(previousMonthSameDay("2025-03-30"), "2025-02-28");
    assert.equal(previousMonthSameDay("2024-03-30"), "2024-02-29");
  });
  it("a month-end closing stays at month end", () => {
    assert.equal(previousMonthSameDay("2025-02-28"), "2025-01-31");
    assert.equal(previousMonthSameDay("2025-04-30"), "2025-03-31");
    assert.equal(previousMonthSameDay("2025-03-31"), "2025-02-28");
  });
  it("starts the day after, never after the closing", () => {
    assert.equal(monthBefore("2024-09-26"), "2024-08-27");
    assert.equal(monthBefore("2025-03-31"), "2025-03-01");
    assert.equal(monthBefore("2025-01-21"), "2024-12-22");
    for (const d of ["2024-09-26", "2025-03-31", "2025-02-28", "2025-01-01", "2024-02-29"]) assert.ok(monthBefore(d) <= d);
  });
});

describe("reconcile: an opening the import didn't record", () => {
  const earlier = [
    { closingDate: "2025-01-21", closingCents: -12000 },
    { closingDate: "2025-02-21", closingCents: -8050 },
    { closingDate: "2025-04-21", closingCents: -100 },
  ];
  it("is the closing of the statement right before it", () => {
    assert.deepEqual(openingFromPrevious(earlier, "2025-03-21"), { periodStart: "2025-02-22", openingCents: -8050 });
    assert.deepEqual(openingFromPrevious(earlier, "2025-02-21"), { periodStart: "2025-01-22", openingCents: -12000 });
  });
  it("not when a statement is missing between them, or there's none before", () => {
    assert.equal(openingFromPrevious(earlier, "2025-06-21"), null);
    assert.equal(openingFromPrevious(earlier, "2025-01-21"), null);
    assert.equal(openingFromPrevious([], "2025-01-21"), null);
  });
  it("not when the one right before has no known closing, even if an older one has", () => {
    const gap = [
      { closingDate: "2025-01-21", closingCents: -12000 },
      { closingDate: "2025-02-21", closingCents: null },
    ];
    assert.equal(openingFromPrevious(gap, "2025-03-21"), null);
  });
  it("a closing known twice (a PDF and its lock) counts once it's known", () => {
    const twice = [
      { closingDate: "2025-02-21", closingCents: null },
      { closingDate: "2025-02-21", closingCents: 0 },
    ];
    assert.deepEqual(openingFromPrevious(twice, "2025-03-21"), { periodStart: "2025-02-22", openingCents: 0 });
    assert.deepEqual(openingFromPrevious([...twice].reverse(), "2025-03-21"), { periodStart: "2025-02-22", openingCents: 0 });
  });
});
