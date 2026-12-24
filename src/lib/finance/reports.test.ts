import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { CategoryGroupKind } from "@/lib/db/schema";
import { classifyFlows } from "./budget";
import { bpsToPercentString, cashFlowCsv, categoryCsv, csvMoney, toCsv } from "./report-csv";
import {
  cashFlowReport,
  categoryMatrix,
  FLOW_PERIODS,
  merchantRows,
  merchantSummary,
  parseReportPeriod,
  resolveRange,
  viewAmount,
  yoyCategories,
  yoyMonths,
  yoyWindow,
  type CategoryInfo,
  type MonthFlow,
} from "./reports";

// Synthetic household: family groups, one of my personal categories, two of another member's.
type Meta = CategoryInfo & { groupKind: CategoryGroupKind };
const cat = (
  id: string,
  label: string,
  groupId: string,
  groupKind: CategoryGroupKind,
  groupSort: number,
  sort: number,
  mine = true,
  owner: string | null = null,
): Meta => ({
  label,
  groupId,
  groupName: { inc: "Income", fix: "Bills", var: "Everyday", sav: "Savings" }[groupId] ?? groupId,
  groupKind,
  groupSort,
  sort,
  mine,
  ownerUserId: owner,
});
const INDEX = new Map<string, Meta>([
  ["salary", cat("salary", "Salary", "inc", "income", 0, 0)],
  ["rent", cat("rent", "Rent", "fix", "fixed", 1, 0)],
  ["power", cat("power", "Power", "fix", "fixed", 1, 1)],
  ["groceries", cat("groceries", "Groceries", "var", "variable", 2, 0)],
  ["dining", cat("dining", "Dining", "var", "variable", 2, 1)],
  ["hobby", cat("hobby", "Hobby", "var", "variable", 2, 2, true, "me")],
  ["emergency", cat("emergency", "Emergency fund", "sav", "savings", 3, 0)],
  ["sam-gym", cat("sam-gym", "Sam's personal", "var", "variable", 2, 3, false, "sam")],
  ["sam-games", cat("sam-games", "Sam's personal", "fix", "fixed", 1, 3, false, "sam")],
]);
const kindOf = (id: string | null) => (id ? (INDEX.get(id)?.groupKind ?? null) : null);

const flow = (month: string, categoryId: string | null, inflow: number, outflow: number): MonthFlow => ({
  month,
  categoryId,
  inflow,
  outflow,
  net: inflow + outflow,
});

describe("report periods", () => {
  test("12 months end at the selected month; the current month is partial", () => {
    const r = resolveRange("12m", "2026-12", "2026-12-06", null);
    assert.equal(r.months.length, 12);
    assert.equal(r.months[0], "2026-01");
    assert.equal(r.from, "2026-01-01");
    assert.equal(r.to, "2026-12-31");
    assert.equal(r.partialMonth, "2026-12");
    assert.equal(r.fullMonths, 11);
  });

  test("a past month has no partial month; 24 months reach back two years", () => {
    const r = resolveRange("24m", "2026-06", "2026-12-06", null);
    assert.deepEqual([r.months[0], r.months.at(-1), r.months.length], ["2024-07", "2026-06", 24]);
    assert.equal(r.partialMonth, null);
    assert.equal(r.fullMonths, 24);
  });

  test("year to date and calendar year", () => {
    const ytd = resolveRange("ytd", "2025-04", "2026-12-06", null);
    assert.deepEqual([ytd.months[0], ytd.months.at(-1)], ["2025-01", "2025-04"]);
    const pastYear = resolveRange("year", "2025-04", "2026-12-06", null);
    assert.deepEqual([pastYear.months[0], pastYear.months.at(-1), pastYear.partialMonth], ["2025-01", "2025-12", null]);
    const thisYear = resolveRange("year", "2026-03", "2026-12-06", null);
    assert.deepEqual([thisYear.months.at(-1), thisYear.partialMonth], ["2026-12", "2026-12"]);
  });

  test("one month is the selected month alone, so far when it's the current one", () => {
    const past = resolveRange("month", "2026-04", "2026-12-06", null);
    assert.deepEqual([past.months, past.from, past.to, past.partialMonth, past.fullMonths], [["2026-04"], "2026-04-01", "2026-04-30", null, 1]);
    const now = resolveRange("month", "2026-12", "2026-12-06", null);
    assert.deepEqual([now.months, now.partialMonth, now.fullMonths], [["2026-12"], "2026-12", 0]);
    assert.equal(parseReportPeriod("month"), "12m");
    assert.equal(parseReportPeriod("month", FLOW_PERIODS, "month"), "month");
    assert.equal(parseReportPeriod("24m", FLOW_PERIODS, "month"), "month");
  });

  test("never past the current month", () => {
    const r = resolveRange("12m", "2027-03", "2026-12-06", null);
    assert.equal(r.months.at(-1), "2026-12");
  });

  test("months before the first transaction are left out", () => {
    const r = resolveRange("24m", "2026-12", "2026-12-06", "2026-08");
    assert.deepEqual(r.months, ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    assert.equal(r.historyStart, "2026-08");
    assert.equal(r.fullMonths, 4);
    const before = resolveRange("12m", "2025-03", "2026-12-06", "2026-08");
    assert.deepEqual(before.months, ["2025-03"]);
  });
});

describe("views mirror classifyFlows", () => {
  const flows = [
    flow("2026-01", "salary", 500000, 0),
    flow("2026-01", "salary", 0, -2000), // a payroll correction
    flow("2026-01", "rent", 0, -150000),
    flow("2026-01", "groceries", 1500, -40000), // a refund inside groceries
    flow("2026-01", null, 2500, -7000),
    flow("2026-01", "emergency", 0, -50000),
    flow("2026-01", "sam-gym", 0, -3000),
  ];
  test("spending, income and set aside add up to the Overview figures", () => {
    const t = classifyFlows(
      flows.map((f) => ({
        kind: kindOf(f.categoryId),
        inflow: f.inflow,
        outflow: f.outflow,
      })),
    );
    const sum = (view: "spending" | "income" | "savings") =>
      flows.reduce((s, f) => s + (viewAmount(view, kindOf(f.categoryId), f) ?? 0), 0);
    assert.equal(sum("spending"), t.expenseCents);
    assert.equal(sum("income"), t.incomeCents);
    assert.equal(sum("savings"), t.savingsCents);
  });

  test("an uncategorized row is income when money came in and spending when it went out", () => {
    const f = flow("2026-01", null, 2500, -7000);
    assert.equal(viewAmount("spending", null, f), 7000);
    assert.equal(viewAmount("income", null, f), 2500);
    assert.equal(viewAmount("savings", null, f), null);
  });

  test("zero spending is a plain zero, not -0", () => {
    assert.ok(Object.is(viewAmount("spending", "fixed", flow("2026-01", "rent", 0, 0)), 0));
  });
});

describe("cash flow report", () => {
  const range = resolveRange("12m", "2026-03", "2026-03-15", "2026-01");
  const flows = [
    flow("2026-01", "salary", 400000, 0),
    flow("2026-01", "rent", 0, -150000),
    flow("2026-02", "salary", 400000, 0),
    flow("2026-02", "groceries", 0, -50000),
    flow("2026-02", "emergency", 0, -20000),
    flow("2026-03", "groceries", 0, -10000),
    flow("2025-12", "salary", 999999, 0), // outside the range
  ];

  test("one row per month with net and savings rate", () => {
    const r = cashFlowReport(range, flows, kindOf);
    assert.deepEqual(
      r.rows.map((m) => [m.month, m.incomeCents, m.expenseCents, m.savingsCents, m.netCents, m.savingsRateBps, m.partial]),
      [
        ["2026-01", 400000, 150000, 0, 250000, 6250, false],
        ["2026-02", 400000, 50000, 20000, 350000, 8750, false],
        ["2026-03", 0, 10000, 0, -10000, null, true],
      ],
    );
    assert.equal(r.total.incomeCents, 800000);
    assert.equal(r.total.expenseCents, 210000);
    assert.equal(r.total.netCents, 590000);
  });

  test("averages leave the partial current month out", () => {
    const r = cashFlowReport(range, flows, kindOf);
    assert.deepEqual(r.average, {
      incomeCents: 400000,
      expenseCents: 100000,
      savingsCents: 10000,
      savingsRateBps: 7500,
      netCents: 300000,
    });
  });

  test("only a partial month: no average", () => {
    const r = cashFlowReport(resolveRange("12m", "2026-03", "2026-03-15", "2026-03"), flows, kindOf);
    assert.equal(r.average, null);
  });
});

describe("category matrix", () => {
  const range = resolveRange("12m", "2026-02", "2026-06-01", "2026-01");
  const flows = [
    flow("2026-01", "rent", 0, -150000),
    flow("2026-02", "rent", 0, -150000),
    flow("2026-01", "groceries", 2000, -42000),
    flow("2026-02", "groceries", 0, -38000),
    flow("2026-02", "dining", 0, -9000),
    flow("2026-01", "sam-gym", 0, -4000),
    flow("2026-02", "sam-games", 0, -6000),
    flow("2026-01", null, 5000, -1000),
    flow("2026-01", "salary", 400000, 0),
    flow("2026-02", "power", 0, 0),
  ];

  test("rows grouped like the budget, biggest first, masked and uncategorized last", () => {
    const m = categoryMatrix(range, flows, INDEX, "spending");
    assert.deepEqual(
      m.groups.map((g) => [g.label, g.rows.map((r) => r.label)]),
      [
        ["Bills", ["Rent"]],
        ["Everyday", ["Groceries", "Dining"]],
        ["Other members", ["Sam's personal"]],
        ["Uncategorized", ["Uncategorized"]],
      ],
    );
  });

  test("another member's personal categories pool into one row without their ids", () => {
    const m = categoryMatrix(range, flows, INDEX, "spending");
    const masked = m.groups.find((g) => g.key === "masked")!.rows[0];
    assert.equal(masked.key, "masked:sam");
    assert.deepEqual(masked.cells, [4000, 6000]);
    assert.deepEqual(masked.categoryIds, []);
    assert.equal(masked.masked, true);
  });

  test("refunds lower a category; uncategorized counts money out only", () => {
    const m = categoryMatrix(range, flows, INDEX, "spending");
    const rows = m.groups.flatMap((g) => g.rows);
    assert.deepEqual(rows.find((r) => r.key === "groceries")!.cells, [40000, 38000]);
    assert.deepEqual(rows.find((r) => r.key === "uncategorized")!.cells, [1000, 0]);
    assert.equal(
      rows.find((r) => r.key === "power"),
      undefined,
      "an all-zero row is left out",
    );
  });

  test("column totals equal the cash flow spending; shares and averages", () => {
    const m = categoryMatrix(range, flows, INDEX, "spending");
    const cf = cashFlowReport(range, flows, kindOf);
    assert.deepEqual(
      m.cells,
      cf.rows.map((r) => r.expenseCents),
    );
    assert.equal(m.total, 398000);
    const rent = m.groups[0].rows[0];
    assert.equal(rent.average, 150000);
    assert.equal(rent.shareBps, 7538);
    assert.equal(m.groups[0].total, 300000);
  });

  test("the income view", () => {
    const m = categoryMatrix(range, flows, INDEX, "income");
    assert.deepEqual(
      m.groups.flatMap((g) => g.rows.map((r) => [r.key, r.total])),
      [
        ["salary", 400000],
        ["uncategorized", 5000],
      ],
    );
  });
});

describe("year over year", () => {
  test("the current month compares to the same day a year earlier", () => {
    assert.deepEqual(yoyWindow("2026-12", "2026-12-06"), {
      year: 2026,
      month: "2026-12",
      thisFrom: "2026-01-01",
      thisTo: "2026-12-06",
      lastFrom: "2025-01-01",
      lastTo: "2025-12-06",
      partial: true,
    });
  });

  test("a finished month compares whole months, February included", () => {
    const w = yoyWindow("2025-02", "2026-12-06");
    assert.deepEqual([w.thisTo, w.lastTo, w.partial], ["2025-02-28", "2024-02-29", false]);
    const leap = yoyWindow("2028-02", "2028-02-29");
    assert.deepEqual([leap.thisTo, leap.lastTo, leap.partial], ["2028-02-29", "2027-02-28", false]);
  });

  test("months: this year stops at the window, last year runs the whole year", () => {
    const w = yoyWindow("2026-03", "2026-03-10");
    const flows = [
      flow("2026-01", "groceries", 0, -30000),
      flow("2026-03", "groceries", 0, -5000),
      flow("2025-01", "groceries", 0, -25000),
      flow("2025-07", "dining", 0, -8000),
      flow("2025-07", "salary", 400000, 0),
    ];
    const months = yoyMonths(w, flows, kindOf, "spending");
    assert.equal(months.length, 12);
    assert.deepEqual(months[0], {
      month: "2026-01",
      thisCents: 30000,
      lastCents: 25000,
      partial: false,
    });
    assert.deepEqual(months[2], {
      month: "2026-03",
      thisCents: 5000,
      lastCents: 0,
      partial: true,
    });
    assert.deepEqual(months[6], {
      month: "2026-07",
      thisCents: null,
      lastCents: 8000,
      partial: false,
    });
  });

  test("categories by biggest change; no percentage when last year had nothing", () => {
    const c = yoyCategories(
      [
        { categoryId: "groceries", inflow: 0, outflow: -60000, net: -60000 },
        { categoryId: "dining", inflow: 0, outflow: -5000, net: -5000 },
        { categoryId: "sam-gym", inflow: 0, outflow: -1000, net: -1000 },
      ],
      [
        { categoryId: "groceries", inflow: 0, outflow: -50000, net: -50000 },
        { categoryId: "rent", inflow: 0, outflow: -30000, net: -30000 },
        { categoryId: "sam-games", inflow: 0, outflow: -2000, net: -2000 },
      ],
      INDEX,
      "spending",
    );
    assert.deepEqual(
      c.rows.map((r) => [r.key, r.lastCents, r.thisCents, r.changeCents, r.changeBps]),
      [
        ["rent", 30000, 0, -30000, -10000],
        ["groceries", 50000, 60000, 10000, 2000],
        ["dining", 0, 5000, 5000, null],
        ["masked:sam", 2000, 1000, -1000, -5000],
      ],
    );
    assert.deepEqual([c.lastCents, c.thisCents, c.changeCents, c.changeBps], [82000, 66000, -16000, -1951]);
  });
});

describe("merchants", () => {
  test("spending per merchant; refunds and income don't count as spending", () => {
    const { rows, totalCents, givenBack } = merchantRows(
      [
        {
          key: "grocer",
          categoryId: "groceries",
          inflow: 1000,
          outflow: -21000,
          net: -20000,
          count: 4,
          outCount: 3,
          lastDate: "2026-02-20",
        },
        {
          key: "grocer",
          categoryId: null,
          inflow: 500,
          outflow: -2500,
          net: -2000,
          count: 2,
          outCount: 1,
          lastDate: "2026-02-25",
        },
        {
          key: "employer",
          categoryId: "salary",
          inflow: 400000,
          outflow: 0,
          net: 400000,
          count: 1,
          outCount: 0,
          lastDate: "2026-02-01",
        },
        {
          key: "returns",
          categoryId: "dining",
          inflow: 3000,
          outflow: -1000,
          net: 2000,
          count: 2,
          outCount: 1,
          lastDate: "2026-02-03",
        },
        {
          key: "cafe",
          categoryId: "dining",
          inflow: 0,
          outflow: -7500,
          net: -7500,
          count: 3,
          outCount: 3,
          lastDate: "2026-01-30",
        },
      ],
      new Map([
        ["grocer", "Corner Grocer"],
        ["cafe", "Cafe"],
      ]),
      kindOf,
    );
    assert.deepEqual(
      rows.map((r) => [r.key, r.name, r.spendCents, r.count, r.averageCents, r.lastDate, r.shareBps]),
      [
        ["grocer", "Corner Grocer", 22500, 5, 4500, "2026-02-25", 7500],
        ["cafe", "Cafe", 7500, 3, 2500, "2026-01-30", 2500],
      ],
    );
    // $20.00 more came back from "returns" than was spent there: not a row, but in the total, as in Cash flow.
    assert.deepEqual(givenBack, { count: 1, cents: -2000 });
    assert.equal(totalCents, 28000);
  });

  test("one merchant by month and by category", () => {
    const range = resolveRange("12m", "2026-02", "2026-06-01", "2026-01");
    const s = merchantSummary(
      range,
      [
        {
          transactionId: "a",
          date: "2026-01-05",
          categoryId: "groceries",
          amountCents: -4000,
        },
        {
          transactionId: "b",
          date: "2026-01-20",
          categoryId: "groceries",
          amountCents: 1000,
        },
        {
          transactionId: "c",
          date: "2026-02-02",
          categoryId: null,
          amountCents: -2000,
        },
        {
          transactionId: "d",
          date: "2026-02-03",
          categoryId: null,
          amountCents: 500,
        },
        {
          transactionId: "e",
          date: "2026-02-04",
          categoryId: "sam-gym",
          amountCents: -1500,
        },
        {
          transactionId: "f",
          date: "2026-02-05",
          categoryId: "salary",
          amountCents: 9000,
        },
      ],
      INDEX,
    );
    assert.deepEqual(s.cells, [3000, 3500]);
    assert.equal(s.spendCents, 6500);
    assert.equal(s.count, 4);
    assert.equal(s.monthlyCents, 3250);
    assert.deepEqual(
      s.categories.map((c) => [c.label, c.spendCents]),
      [
        ["Groceries", 3000],
        ["Uncategorized", 2000],
        ["Sam's personal", 1500],
      ],
    );
  });
});

describe("CSV", () => {
  test("text is quoted and formula-looking text is neutralized; numbers stay numbers", () => {
    const csv = toCsv(
      ["Name", "Amount"],
      [
        ['=HYPERLINK("x")', csvMoney(-1234)],
        ["+1 call me", csvMoney(5)],
        ["-rf", { num: "1e5" }],
        ["@sum", null],
        ['Say "hi", ok', { num: "12" }],
      ],
    );
    assert.equal(
      csv,
      '﻿"Name","Amount"\r\n' +
        '"\'=HYPERLINK(""x"")",-12.34\r\n' +
        '"\'+1 call me",0.05\r\n' +
        '"\'-rf","1e5"\r\n' +
        '"\'@sum",\r\n' +
        '"Say ""hi"", ok",12\r\n',
    );
  });

  test("percentages from basis points, exactly", () => {
    assert.deepEqual([1234, -5, 0, 10000, -10000, 7].map(bpsToPercentString), ["12.34", "-0.05", "0.00", "100.00", "-100.00", "0.07"]);
  });

  test("report CSVs carry totals and averages", () => {
    const range = resolveRange("12m", "2026-02", "2026-02-10", "2026-01");
    const flows = [flow("2026-01", "salary", 400000, 0), flow("2026-01", "rent", 0, -100000), flow("2026-02", "rent", 0, -100000)];
    const lines = cashFlowCsv(cashFlowReport(range, flows, kindOf))
      .trimEnd()
      .split("\r\n");
    assert.deepEqual(lines.slice(1), [
      '"2026-01",4000.00,1000.00,0.00,3000.00,75.00,',
      '"2026-02",0.00,1000.00,0.00,-1000.00,,"so far"',
      '"Total",4000.00,2000.00,0.00,2000.00,50.00,',
      '"Monthly average",4000.00,1000.00,0.00,3000.00,75.00,"full months"',
    ]);
    const cat = categoryCsv(categoryMatrix(range, flows, INDEX, "spending"))
      .trimEnd()
      .split("\r\n");
    assert.deepEqual(cat, [
      '﻿"Group","Category","2026-01","2026-02","Total","Monthly average","Share %"',
      '"Bills","Rent",1000.00,1000.00,2000.00,1000.00,100.00',
      '"","Total",1000.00,1000.00,2000.00,1000.00,100.00',
    ]);
  });
});
