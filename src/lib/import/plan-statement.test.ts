import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkedPlanStatement, isPlanStatement, parsePlanStatement, planStatementProblems, PlanStatementError } from "./plan-statement";
import type { PdfLine } from "./statement";

/** A synthetic statement's lines: every figure is made up, laid out the way the plan's PDF prints them. */
let y = 0;
const line = (page: number, ...cells: string[]): PdfLine => {
  y += 12;
  return { page, y, cells: cells.map((text, i) => ({ x: 40 + i * 60, x2: 90 + i * 60, text })), text: cells.join(" ") };
};

function sampleLines(overrides: { ending?: string; fees?: string } = {}): PdfLine[] {
  return [
    line(1, "Consolidated Retirement Account Statement"),
    line(1, "January 1, 2030 - March 31, 2030", "Page 1 of 4"),
    line(1, "AB123456 00001", "401(k) Plan", "Example Employer", "$1,476.45"),
    line(1, "Beginning Balance—All Accounts", "$1,000.00", "Personalized Rate of Return—All Accounts"),
    line(1, "Your Contributions", "$300.00", "5.00%", "6.10%"),
    line(1, "Employer Contributions", "$100.00"),
    line(1, "Money Out", "$0.00", "Your Personal Rate of Return (PRR)"),
    line(1, "Credits/Fees", overrides.fees ?? "-$1.00"),
    line(1, "Gain/Loss", "$77.45"),
    line(1, "Ending Balance—All Accounts", overrides.ending ?? "$1,476.45"),
    line(2, "AB123456 00001 - 401(k) Plan - Example Employer"),
    line(2, "Recent Activity"),
    line(2, "Fund", "Ticker", "Balance", "Money In", "Money Out", "Transfers", "Credits/Fees", "Gain/Loss", "Balance", "Units/Shares", "account"),
    line(2, "Multi-Asset/Other"),
    line(2, "Sample Target 2035 Fund", "SMPLX", "$1,000.00", "$300.00", "$0.00", "$0.00", "-$1.00", "$75.45", "$1,374.45", "130.900000", "93%"),
    line(2, "Plan Stable Index Trust", "$0.00", "$100.00", "$0.00", "$0.00", "$0.00", "$2.00", "$102.00", "5.000000", "7%"),
    line(2, "Totals", "$1,000.00", "$400.00", "$0.00", "$0.00", "-$1.00", "$77.45", "$1,476.45", "100%"),
    line(3, "Transaction Details", "- some accounts require that your statement include more on certain transactions."),
    line(3, "Date/Type", "Fund", "Category Type", "Unit/Share Value", "# Units/Shares", "Amount"),
    line(3, "Contributions"),
    line(3, "01/15/2030", "Sample Target 2035 Fund", "Money In", "10.000000", "15.000000", "$150.00"),
    line(3, "02/15/2030", "Sample Target 2035 Fund", "Money In", "10.000000", "15.000000", "$150.00"),
    line(3, "03/01/2030", "Plan Stable Index Trust", "Money In", "20.000000", "5.000000", "$100.00"),
    line(3, "Fees And Expenses"),
    line(3, "01/31/2030", "Sample Target 2035 Fund", "Administrative Fee - Pro-Rata", "10.000000", "-0.200000", "-$2.00"),
    line(3, "01/31/2030", "Sample Target 2035 Fund", "Plan Service Credit", "10.000000", "0.100000", "$1.00"),
    line(4, "Transaction Details", "- some accounts require that your statement include more on certain transactions."),
    line(4, "Fund", "Date Declared", "# Units/Shares", "Unit/Share Value", "Amount", "Date Credited", "# Units/Shares", "Unit/Share Value", "Amount"),
    line(4, "Periodic Dividends"),
    line(4, "Sample Target 2035 Fund", "03/19/2030", "1.000000", "10.500000", "$10.50", "03/20/2030", "1.000000", "10.500000", "$10.50"),
    line(4, "Total", "$10.50"),
    line(4, "Fee/Credit Details"),
    line(4, "Recordkeeping", "$1.00"),
  ];
}

describe("parsePlanStatement", () => {
  it("reads the period, the summary, each fund and every row, and it all adds up", () => {
    const s = parsePlanStatement(sampleLines());
    assert.equal(s.from, "2030-01-01");
    assert.equal(s.to, "2030-03-31");
    assert.equal(s.account, "AB123456 00001");
    assert.equal(s.plan, "401(k) Plan");
    assert.equal(s.beginningCents, 100_000);
    assert.equal(s.endingCents, 147_645);
    assert.equal(s.yoursCents + s.employerCents, 40_000);
    assert.equal(s.feesCents, -100);
    assert.deepEqual(
      s.funds.map((f) => [f.name, f.ticker, f.endingCents, f.units]),
      [
        ["Sample Target 2035 Fund", "SMPLX", 137_445, "130.900000"],
        ["Plan Stable Index Trust", null, 10_200, "5.000000"],
      ],
    );
    assert.deepEqual(
      s.activity.map((a) => [a.date, a.kind, a.units, a.amountCents]),
      [
        ["2030-01-15", "contribution", "15.000000", 15_000],
        ["2030-02-15", "contribution", "15.000000", 15_000],
        ["2030-03-01", "contribution", "5.000000", 10_000],
        ["2030-01-31", "fee", "-0.200000", -200],
        ["2030-01-31", "credit", "0.100000", 100],
        ["2030-03-20", "dividend", "1.000000", 1_050],
      ],
    );
    assert.equal(s.activity.at(-1)!.price, "10.500000");
    assert.deepEqual(s.problems, []);
  });

  it("says what doesn't add up", () => {
    const ending = parsePlanStatement(sampleLines({ ending: "$1,476.40" }));
    assert.ok(ending.problems.some((p) => p.startsWith("The summary doesn't add up")));
    assert.ok(ending.problems.some((p) => p.startsWith("The funds' ending balances add up to")));
    const fees = parsePlanStatement(sampleLines({ fees: "-$1.05" }));
    assert.ok(fees.problems.some((p) => p.startsWith("The fees and credits listed add up to")));
  });

  it("knows its own layout and refuses anything else", () => {
    assert.equal(isPlanStatement(sampleLines()), true);
    const bank = [line(1, "Account Summary"), line(1, "01/02/2030", "COFFEE SHOP", "-$4.50")];
    assert.equal(isPlanStatement(bank), false);
    assert.throws(() => parsePlanStatement(bank), PlanStatementError);
    const noPeriod = sampleLines().filter((l) => !l.text.includes("January 1, 2030"));
    assert.throws(() => parsePlanStatement(noPeriod), /period/);
  });

  it("refuses a statement that lists two plans", () => {
    const lines = sampleLines();
    lines.splice(3, 0, line(1, "AB123456 00002", "457(b) Plan", "Example Employer", "$5.00"));
    assert.throws(() => parsePlanStatement(lines), /more than one plan/);
  });
});

describe("checkedPlanStatement", () => {
  it("works the problems out again, whatever the browser sent", () => {
    const s = parsePlanStatement(sampleLines());
    const sent = { ...s, endingCents: s.endingCents + 1, problems: [] };
    const checked = checkedPlanStatement(sent);
    assert.ok(checked.problems.length > 0);
    assert.deepEqual(checked.problems, planStatementProblems(sent));
  });

  it("refuses malformed figures", () => {
    const s = parsePlanStatement(sampleLines());
    assert.throws(() => checkedPlanStatement({ ...s, endingCents: 1.5 }));
    assert.throws(() => checkedPlanStatement({ ...s, from: "2030-02-30" }));
    assert.throws(() => checkedPlanStatement({ ...s, funds: [{ ...s.funds[0], units: "1.5" }] }));
  });
});
