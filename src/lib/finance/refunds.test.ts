import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { refundEntryProblem, refundForecastDate, refundLate, refundSuggestions, type DepositRow, type RefundFacts } from "./refunds";

// A $64.99 pair of shoes bought on the card Nov 3, returned: $64.99 expected back by Nov 20.
const refund: RefundFacts = {
  id: "r1",
  accountId: "card",
  chargeDate: "2026-11-03",
  chargeCents: -6499,
  merchantKey: "zappos",
  amountCents: 6499,
  expectedBy: "2026-11-20",
};
const dep = (id: string, date: string, amountCents: number, merchantKey: string | null, extra: Partial<DepositRow> = {}): DepositRow => ({
  id,
  accountId: "card",
  date,
  amountCents,
  merchantKey,
  isTransfer: false,
  ...extra,
});

describe("refunds: suggestions", () => {
  it("the same merchant and the exact amount first, then the nearest amount, then the earliest", () => {
    const deposits = [
      dep("payment", "2026-11-12", 50000, "online payment thank you", { isTransfer: true }),
      dep("other-card", "2026-11-12", 6499, "zappos", { accountId: "checking" }),
      dep("before", "2026-11-01", 6499, "zappos"),
      dep("exact-other", "2026-11-14", 6499, "amazon"),
      dep("partial", "2026-11-10", 3250, "zappos com"),
      dep("best", "2026-11-15", 6499, "zappos"),
      dep("too-big", "2026-11-16", 7000, "zappos"),
      dep("claimed", "2026-11-11", 6499, "zappos"),
      dep("unrelated", "2026-11-11", 1200, "starbucks"),
    ];
    const s = refundSuggestions(refund, deposits, new Set(["claimed"]));
    assert.deepEqual(
      s.map((x) => [x.transactionId, x.exact, x.sameMerchant]),
      [
        ["best", true, true],
        ["partial", false, true],
        ["exact-other", true, false],
      ],
    );
  });

  it("a deposit up to 60 days after the due day still counts, not one later", () => {
    assert.equal(refundSuggestions(refund, [dep("late", "2027-01-19", 6499, "zappos")], new Set()).length, 1);
    assert.equal(refundSuggestions(refund, [dep("later", "2027-01-20", 6499, "zappos")], new Set()).length, 0);
  });
});

describe("refunds: late and the forecast", () => {
  it("late the day after it was due", () => {
    assert.equal(refundLate("2026-11-20", "2026-11-20"), false);
    assert.equal(refundLate("2026-11-20", "2026-11-21"), true);
  });

  it("never counted once a deposit is here, today while a week late, not past the horizon", () => {
    const today = "2026-11-25";
    const end = "2026-12-25";
    assert.equal(refundForecastDate({ expectedBy: "2026-12-01", hasDeposit: false }, today, end), "2026-12-01");
    assert.equal(refundForecastDate({ expectedBy: "2026-12-01", hasDeposit: true }, today, end), null);
    assert.equal(refundForecastDate({ expectedBy: "2026-11-18", hasDeposit: false }, today, end), today);
    assert.equal(refundForecastDate({ expectedBy: "2026-11-17", hasDeposit: false }, today, end), null);
    assert.equal(refundForecastDate({ expectedBy: "2026-12-26", hasDeposit: false }, today, end), null);
  });
});

describe("refunds: what a person typed", () => {
  const charge = { date: "2026-11-03", amountCents: -6499 };
  it("at most the charge, not before it, within about a year", () => {
    assert.equal(refundEntryProblem({ amountCents: 6499, expectedBy: "2026-11-20" }, charge), null);
    assert.equal(refundEntryProblem({ amountCents: 6500, expectedBy: "2026-11-20" }, charge)?.field, "amount");
    assert.equal(refundEntryProblem({ amountCents: 0, expectedBy: "2026-11-20" }, charge)?.field, "amount");
    assert.equal(refundEntryProblem({ amountCents: 100, expectedBy: "2026-11-02" }, charge)?.field, "date");
    assert.equal(refundEntryProblem({ amountCents: 100, expectedBy: "2027-12-31" }, charge)?.field, "date");
    assert.equal(refundEntryProblem({ amountCents: 100, expectedBy: "2026-11-20" }, { date: "2026-11-03", amountCents: 6499 })?.field, "amount");
  });
});
