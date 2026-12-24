import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { budgetYear, yearMonths, type BudgetYearInput, type YearCategory } from "./budget-year";

const months = yearMonths("2026-07");
const cat = (id: string, kind: YearCategory["kind"], groupId: string, groupSort: number, isHidden = false): YearCategory => ({
  id,
  name: id,
  groupId,
  groupName: groupId,
  groupSort,
  kind,
  isHidden,
});
const perMonth = (entries: [string, number][]) => new Map(entries);
const every = (cents: number) => new Map(months.map((m) => [m, cents]));

// Worked on paper first: the expected figures below are hand sums.
function input(ytdThrough = "2026-03"): BudgetYearInput {
  return {
    months,
    ytdThrough,
    categories: [
      cat("Paycheck", "income", "Income", 1),
      cat("Rent", "fixed", "Bills", 2),
      cat("Groceries", "variable", "Everyday", 3),
      cat("Old", "variable", "Everyday", 3, true),
      cat("Vacation", "savings", "Savings", 4),
    ],
    budgets: new Map([
      ["Paycheck", perMonth([["2026-01", 500000], ["2026-02", 500000], ["2026-03", 500000]])],
      ["Rent", every(150000)],
      ["Groceries", perMonth([["2026-01", 60000], ["2026-02", 60000], ["2026-03", 60000]])],
      ["Vacation", perMonth([["2026-03", 20000]])],
    ]),
    nets: new Map([
      ["Paycheck", perMonth([["2026-01", 510000], ["2026-02", 500000]])],
      ["Rent", perMonth([["2026-01", -150000], ["2026-02", -150000], ["2026-03", -155000]])],
      ["Groceries", perMonth([["2026-01", -62550], ["2026-02", -48000], ["2026-03", -30010]])],
      ["Vacation", perMonth([["2026-03", -20000]])],
    ]),
    outside: new Map([
      ["2026-01", { uncategorizedOutflow: 1234, uncategorizedInflow: 700, outOfScopeOutflow: 1000 }],
      ["2026-03", { uncategorizedOutflow: 500, uncategorizedInflow: 0, outOfScopeOutflow: 0 }],
      ["2026-04", { uncategorizedOutflow: 999, uncategorizedInflow: 0, outOfScopeOutflow: 0 }],
    ]),
  };
}

describe("budget year", () => {
  it("lists January to December", () => {
    assert.deepEqual(yearMonths("2026-07"), [
      "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
      "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
    ]);
  });

  it("shows each month's budgeted, spent and difference, better as positive", () => {
    const y = budgetYear(input());
    const row = (id: string) => y.groups.flatMap((g) => g.rows).find((r) => r.categoryId === id)!;
    assert.deepEqual(row("Paycheck").cells.slice(0, 3), [
      { budgeted: 500000, used: 510000, diff: 10000 },
      { budgeted: 500000, used: 500000, diff: 0 },
      { budgeted: 500000, used: 0, diff: -500000 },
    ]);
    assert.deepEqual(row("Groceries").cells.slice(0, 3), [
      { budgeted: 60000, used: 62550, diff: -2550 },
      { budgeted: 60000, used: 48000, diff: 12000 },
      { budgeted: 60000, used: 30010, diff: 29990 },
    ]);
    assert.deepEqual(row("Rent").cells[11], { budgeted: 150000, used: 0, diff: 150000 });
    assert.deepEqual(row("Vacation").cells[2], { budgeted: 20000, used: 20000, diff: 0 });
  });

  it("adds year to date through the chosen month only", () => {
    const y = budgetYear(input());
    const row = (id: string) => y.groups.flatMap((g) => g.rows).find((r) => r.categoryId === id)!;
    assert.equal(y.ytdMonths, 3);
    assert.deepEqual(row("Paycheck").ytd, { budgeted: 1500000, used: 1010000, diff: -490000 });
    assert.deepEqual(row("Rent").ytd, { budgeted: 450000, used: 455000, diff: -5000 });
    assert.deepEqual(row("Groceries").ytd, { budgeted: 180000, used: 140560, diff: 39440 });
    assert.deepEqual(y.income.ytd, { budgeted: 1500000, used: 1010000, diff: -490000 });
    assert.deepEqual(y.expense.cells[0], { budgeted: 210000, used: 212550, diff: -2550 });
    assert.deepEqual(y.expense.ytd, { budgeted: 650000, used: 615560, diff: 34440 });
    assert.deepEqual(y.outsideSpending, { cells: [2234, 0, 500, 999, 0, 0, 0, 0, 0, 0, 0, 0], ytd: 2734 });
    assert.equal(y.uncategorizedIncome.ytd, 700);
  });

  it("keeps the groups in order and leaves out a hidden category with nothing in it", () => {
    const y = budgetYear(input());
    assert.deepEqual(
      y.groups.map((g) => [g.name, g.rows.map((r) => r.categoryId)]),
      [["Income", ["Paycheck"]], ["Bills", ["Rent"]], ["Everyday", ["Groceries"]], ["Savings", ["Vacation"]]],
    );
    const withOld = input();
    withOld.nets.set("Old", perMonth([["2026-05", -100]]));
    assert.ok(budgetYear(withOld).groups.flatMap((g) => g.rows).some((r) => r.categoryId === "Old"));
  });

  it("each group's months add up its rows, and the totals add up the groups", () => {
    const y = budgetYear(input());
    for (const g of y.groups) {
      for (let i = 0; i < 12; i++) {
        assert.equal(g.cells[i].used, g.rows.reduce((n, r) => n + r.cells[i].used, 0));
        assert.equal(g.cells[i].budgeted, g.rows.reduce((n, r) => n + r.cells[i].budgeted, 0));
      }
    }
    for (let i = 0; i < 12; i++) {
      const nonIncome = y.groups.filter((g) => g.kind !== "income");
      assert.equal(y.expense.cells[i].used, nonIncome.reduce((n, g) => n + g.cells[i].used, 0));
    }
  });

  it("counts no month before the year and every month after it", () => {
    assert.equal(budgetYear(input("2025-12")).ytdMonths, 0);
    assert.deepEqual(budgetYear(input("2025-12")).income.ytd, { budgeted: 0, used: 0, diff: 0 });
    assert.equal(budgetYear(input("2027-02")).ytdMonths, 12);
  });
});
