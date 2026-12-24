import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import {
  detectRecurring,
  editedSchedule,
  occurrencesBetween,
  seriesOccurrences,
  type HistoryTx,
  type SeriesSchedule,
} from "@/lib/finance/recurring";

let seq = 0;
const tx = (date: ISODate, amountCents: number, merchantKey: string, payee = merchantKey, accountId = "chk"): HistoryTx => ({
  id: `t${++seq}`,
  date,
  amountCents,
  accountId,
  merchantKey,
  payee,
  categoryId: null,
});

const every = (start: ISODate, days: number, count: number) => Array.from({ length: count }, (_, i) => addDays(start, i * days));

describe("detectRecurring", () => {
  test("a February posting keeps an established month-end schedule", () => {
    const history = ["2025-12-31", "2026-01-31", "2026-02-28"].map((d) => tx(d, -2400, "utility"));
    const [p] = detectRecurring(history, "2026-03-01");
    assert.equal(p.lastDate, "2026-02-28");
    assert.equal(p.nextDueDate, "2026-03-31");
  });
  test("a day February or a short month cuts is the day again after it", () => {
    const next = (dates: string[], today: ISODate) => detectRecurring(dates.map((d) => tx(d, -2400, "utility")), today)[0].nextDueDate;
    assert.equal(next(["2025-12-30", "2026-01-30", "2026-02-28"], "2026-03-01"), "2026-03-30");
    assert.equal(next(["2025-11-29", "2025-12-29", "2026-01-29", "2026-02-28"], "2026-03-01"), "2026-03-29");
    assert.equal(next(["2025-11-30", "2025-12-31", "2026-01-31", "2026-02-28"], "2026-03-01"), "2026-03-31");
    assert.equal(next(["2026-04-30", "2026-05-31", "2026-06-30"], "2026-07-01"), "2026-07-31");
    assert.equal(next(["2025-12-31", "2026-03-31", "2026-06-30"], "2026-07-01"), "2026-09-30", "every three months, on the last day");
    // A bill that really comes on the 28th or the 30th stays there.
    assert.equal(next(["2025-12-28", "2026-01-28", "2026-02-28"], "2026-03-01"), "2026-03-28");
    assert.equal(next(["2026-02-28", "2026-03-30", "2026-04-30"], "2026-05-01"), "2026-05-30");
  });
  test("finds a biweekly paycheck as income", () => {
    const history = every("2026-06-05", 14, 10).map((d) => tx(d, 250_000, "acme payroll", "ACME PAYROLL"));
    const [p, ...rest] = detectRecurring(history, "2026-10-25");
    assert.equal(rest.length, 0);
    assert.equal(p.frequency, "biweekly");
    assert.equal(p.amountCents, 250_000);
    assert.equal(p.isSubscription, false);
    assert.equal(p.lastDate, "2026-10-09");
    assert.equal(p.nextDueDate, "2026-10-23");
  });

  test("finds pay on the 15th and the last day as twice a month", () => {
    const dates = ["2026-06-15", "2026-06-30", "2026-07-15", "2026-07-31", "2026-08-14", "2026-08-31", "2026-09-15", "2026-09-30"];
    const [p] = detectRecurring(dates.map((d) => tx(d, 180_000, "globex direct dep")), "2026-10-05");
    assert.equal(p.frequency, "semimonthly");
    assert.ok(p.amountCents > 0);
  });

  test("the 1st and the 15th stay the 1st and the 15th, and a payday that came early isn't due again", () => {
    const dates = ["2026-04-01", "2026-04-15", "2026-05-01", "2026-05-15", "2026-06-01", "2026-06-15", "2026-07-01", "2026-07-15", "2026-07-31"];
    const [p] = detectRecurring(dates.map((d) => tx(d, 180_000, "globex direct dep")), "2026-07-31");
    assert.deepEqual([p.frequency, p.anchorDate, p.nextDueDate], ["semimonthly", "2026-07-01", "2026-08-15"]);
    assert.deepEqual(occurrencesBetween(p.frequency, p.anchorDate, "2026-08-01", "2026-09-30"), ["2026-08-01", "2026-08-15", "2026-09-01", "2026-09-15"]);
  });

  test("three paychecks two weeks apart are every two weeks", () => {
    const [p] = detectRecurring(["2026-01-09", "2026-01-23", "2026-02-06"].map((d) => tx(d, 180_000, "globex direct dep")), "2026-02-10");
    assert.deepEqual([p.frequency, p.nextDueDate], ["biweekly", "2026-02-20"]);
  });

  test("keeps a merchant's refunds out of its bill", () => {
    const bills = every("2026-04-03", 30, 7).map((d) => tx(d, -1_599, "streamco", "STREAMCO"));
    const refunds = ["2026-05-10", "2026-08-12"].map((d) => tx(d, 1_599, "streamco", "STREAMCO"));
    const found = detectRecurring([...bills, ...refunds], "2026-10-15");
    assert.equal(found.length, 1);
    assert.equal(found[0].amountCents, -1_599);
    assert.equal(found[0].frequency, "monthly");
    assert.equal(found[0].occurrences, 7);
  });

  test("a monthly refund pattern is its own deposit, not part of the bill", () => {
    const bills = every("2026-04-03", 30, 7).map((d) => tx(d, -5_000, "gym club"));
    const credits = every("2026-04-05", 30, 7).map((d) => tx(d, 1_000, "gym club"));
    const found = detectRecurring([...bills, ...credits], "2026-10-15");
    assert.deepEqual(found.map((p) => p.amountCents).sort((a, b) => a - b), [-5_000, 1_000]);
  });

  test("income is never a subscription, whatever the name", () => {
    const history = every("2026-04-01", 30, 7).map((d) => tx(d, 40_000, "apple payroll", "APPLE PAYROLL"));
    const [p] = detectRecurring(history, "2026-10-10");
    assert.equal(p.isSubscription, false);
    const bills = every("2026-04-01", 30, 7).map((d) => tx(d, -999, "apple com bill", "APPLE.COM/BILL"));
    assert.equal(detectRecurring(bills, "2026-10-10")[0].isSubscription, true);
  });

  test("transfers never seed a pattern", () => {
    const history = every("2026-04-20", 30, 7).map((d) => ({ ...tx(d, -80_000, "card autopay"), isTransfer: true }));
    assert.deepEqual(detectRecurring(history, "2026-10-25"), []);
  });

  test("a subscription that went up is one fixed pattern at today's price", () => {
    const dates = every("2025-11-09", 30, 13);
    const history = dates.map((d, i) => tx(d, i < 9 ? -999 : -1_599, "streamco", "STREAMCO"));
    const [p, ...rest] = detectRecurring(history, "2026-11-10");
    assert.equal(rest.length, 0);
    assert.equal(p.amountCents, -1_599);
    assert.equal(p.variableAmount, false);
    assert.equal(p.amountToleranceBps, 1000);
    assert.equal(p.isSubscription, false, "STREAMCO is no known service");
    const named = detectRecurring(history.map((t) => ({ ...t, payee: "Netflix", merchantKey: "netflix" })), "2026-11-10");
    assert.equal(named[0].isSubscription, true);
  });

  test("a bill that changes every month stays variable, at its median", () => {
    const amounts = [-13_800, -19_250, -26_500, -15_100, -21_000, -17_300, -16_400, -22_900];
    const history = every("2026-02-18", 30, 8).map((d, i) => tx(d, amounts[i], "power co"));
    const [p] = detectRecurring(history, "2026-10-01");
    assert.equal(p.variableAmount, true);
    assert.equal(p.amountCents, -18_275);
    assert.equal(p.isSubscription, false);
  });

  test("a yearly membership is a subscription", () => {
    const history = [tx("2025-01-12", -6_500, "costco membership", "COSTCO MEMBERSHIP"), tx("2026-01-12", -6_500, "costco membership", "COSTCO MEMBERSHIP")];
    const [p] = detectRecurring(history, "2026-06-01");
    assert.equal(p.frequency, "annual");
    assert.equal(p.isSubscription, true);
  });

  test("a stopped pattern is dropped", () => {
    const history = every("2026-01-10", 30, 5).map((d) => tx(d, -2_000, "old service"));
    assert.deepEqual(detectRecurring(history, "2026-10-10"), []);
  });
});

describe("occurrencesBetween", () => {
  test("monthly keeps the anchor day, clamped to short months", () => {
    assert.deepEqual(occurrencesBetween("monthly", "2026-01-31", "2026-02-01", "2026-04-30"), ["2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  test("biweekly steps from the anchor", () => {
    assert.deepEqual(occurrencesBetween("biweekly", "2026-10-02", "2026-10-10", "2026-11-10"), ["2026-10-16", "2026-10-30"]);
  });
});

describe("editedSchedule", () => {
  const typed = (frequency: SeriesSchedule["frequency"], anchorDate: ISODate, startsOn: ISODate | null = null): SeriesSchedule => ({
    frequency,
    anchorDate,
    startsOn,
    isAutoDetected: false,
  });
  const kept = { dueKept: true, paymentsKept: true };

  test("a due date nobody changed keeps the 31st, though February showed the 28th", () => {
    const before = typed("monthly", "2026-01-31");
    const after = editedSchedule(before, { frequency: "monthly", dueDate: "2026-02-28", ...kept });
    assert.deepEqual(after, before);
    assert.deepEqual(seriesOccurrences(after, "2026-02-01", "2026-04-30"), ["2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  test("a new amount counts from the next due date and still keeps the 31st", () => {
    const after = editedSchedule(typed("monthly", "2025-10-31"), { frequency: "monthly", dueDate: "2026-02-28", dueKept: true, paymentsKept: false });
    // January's payment, made at the old amount, isn't asked for again.
    assert.deepEqual(seriesOccurrences(after, "2026-01-01", "2026-04-30"), ["2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  test("twice a month keeps both days, whichever of them is next", () => {
    const pay = typed("semimonthly", "2026-01-31");
    for (const [dueDate, dates] of [
      ["2026-02-28", ["2026-02-28", "2026-03-16", "2026-03-31"]],
      ["2026-03-16", ["2026-03-16", "2026-03-31"]],
    ] as const) {
      const after = editedSchedule(pay, { frequency: "semimonthly", dueDate, dueKept: true, paymentsKept: false });
      assert.deepEqual(seriesOccurrences(after, "2026-02-01", "2026-03-31"), dates);
    }
  });

  test("another frequency starts on the date shown and keeps the 31st where a month has it", () => {
    const to = (current: SeriesSchedule, frequency: SeriesSchedule["frequency"], dueDate: ISODate, end: ISODate) =>
      seriesOccurrences(editedSchedule(current, { frequency, dueDate, ...kept }), "2025-01-01", end);
    const monthly = typed("monthly", "2026-01-31");
    assert.deepEqual(to(monthly, "quarterly", "2026-02-28", "2026-08-31"), ["2026-02-28", "2026-05-31", "2026-08-31"]);
    assert.deepEqual(to(monthly, "semimonthly", "2026-02-28", "2026-03-31"), ["2026-02-28", "2026-03-16", "2026-03-31"]);
    assert.deepEqual(to(typed("semimonthly", "2026-01-15"), "monthly", "2026-02-28", "2026-03-31"), ["2026-02-28", "2026-03-30"]);
    // Every February: no month of the schedule has a 31st.
    assert.deepEqual(to(monthly, "annual", "2026-02-28", "2027-12-31"), ["2026-02-28", "2027-02-28"]);
    assert.deepEqual(to(monthly, "biweekly", "2026-02-28", "2026-03-31"), ["2026-02-28", "2026-03-14", "2026-03-28"]);
    assert.deepEqual(to(typed("monthly", "2026-01-12"), "quarterly", "2026-02-12", "2026-05-31"), ["2026-02-12", "2026-05-12"]);
  });

  test("a date the person picks is the new schedule", () => {
    const found = { ...typed("monthly", "2026-01-31", "2026-01-31"), isAutoDetected: true };
    const after = editedSchedule(found, { frequency: "monthly", dueDate: "2026-02-20", dueKept: false, paymentsKept: true });
    assert.deepEqual(after, typed("monthly", "2026-02-20"));
    assert.deepEqual(seriesOccurrences(after, "2026-01-01", "2026-03-31"), ["2026-02-20", "2026-03-20"]);
  });

  test("a found item goes on reaching back before its anchor", () => {
    const found = { ...typed("weekly", "2026-12-15"), isAutoDetected: true };
    const after = editedSchedule(found, { frequency: "weekly", dueDate: "2026-12-22", ...kept });
    assert.deepEqual(seriesOccurrences(after, "2026-12-01", "2026-12-22"), ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"]);
  });
});
