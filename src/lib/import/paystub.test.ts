import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  classifyPaystubLabel,
  datesIn,
  earningsAddUp,
  emptyFigures,
  grossCountsUntaxed,
  parsePaystub,
  paystubLinesFromText,
  unaccountedCents,
  type PaystubEarning,
  type PaystubField,
  type PaystubFigures,
  type PaystubLine,
  type PaystubSection,
} from "./paystub";

// Every stub here is made up: invented employers, people and amounts.

/** Positioned lines, as the PDF reader gives them: [x, text] per cell. */
const pdf = (rows: [number, string][][]): PaystubLine[] =>
  rows.map((cells) => ({
    text: cells.map(([, t]) => t).join("  "),
    cells: cells.map(([x, t]) => ({ x, x2: x + t.length * 5, text: t })),
  }));

const earning = (label: string, o: Partial<PaystubEarning> = {}): PaystubEarning => ({ label, hours: null, rate: null, cents: null, ytd: null, untaxed: false, ...o });

const pick = (f: PaystubFigures, ...fields: PaystubField[]) => Object.fromEntries(fields.map((k) => [k, [f[k].current, f[k].ytd]]));

describe("labels", () => {
  test("taxes, retirement and benefits by name; employer and wage-base lines don't count", () => {
    const cases: [string, PaystubField | null][] = [
      ["Federal Income Tax", "federal"],
      ["Fed Withholdng", "federal"],
      ["Fed OASDI/EE", "socialSecurity"],
      ["Social Security Tax", "socialSecurity"],
      ["Fed MED/EE", "medicare"],
      ["Medicare", "medicare"],
      ["Medical", "medical"],
      ["Med Ins Pre Tax", "medical"],
      ["Health Insurance", "medical"],
      ["Dental Insurance", "dental"],
      ["Vision", "vision"],
      ["HEALTHCARE SVGS", "hsa"],
      ["ARIZONA", "state"],
      ["Oregon State Tax", "state"],
      ["West Virginia", "state"],
      ["CA State Income Tax", "state"],
      ["NY Withholdng", "state"],
      ["State Income Tax - CO", "state"],
      ["NYC Withholdng", "local"],
      ["PA LST", "local"],
      ["Philadelphia Wage Tax", "local"],
      ["CA SDI", "otherTax"],
      ["NY Paid Family Leave Insurance", "otherTax"],
      ["401K", "retirement"],
      ["403(b) Pre-Tax", "retirement"],
      ["Roth 401(k)", "roth"],
      ["401k After-Tax", "roth"],
      ["HSA EE", "hsa"],
      ["Dependent Care FSA", "benefits"],
      ["Commuter Transit", "benefits"],
      ["Gross Earnings", "gross"],
      ["Total Gross", "gross"],
      ["Net Pay", "net"],
      ["Take Home Pay", "net"],
      ["401K Loan", "afterTax"],
      ["Vol Benefits", "afterTax"],
      ["United Way", "afterTax"],
      ["401K ER Match", null],
      ["HSA ER", null],
      ["Federal Taxable Wages", null],
      ["Total Taxes", null],
      ["Life Insurance", "afterTax"],
      ["Regular", null],
      ["Overtime", null],
    ];
    for (const [label, want] of cases) assert.equal(classifyPaystubLabel(label), want, label);
  });

  test("the box decides: earnings lines, before vs after tax, the employer's side", () => {
    const cases: [string, PaystubSection, PaystubField | null][] = [
      ["GROUP LIFE", "earnings", "imputed"],
      ["*EMPLOYER HSA", "earnings", "employerHsa"],
      ["*TOOL REIMB", "earnings", "untaxed"],
      ["REGULAR", "earnings", null],
      ["Gross Pay", "earnings", "gross"],
      ["Dental", "aftertax", "afterTax"],
      ["Life Ins", "pretax", "benefits"],
      ["401(k)", "aftertax", "roth"],
      ["Basic Life", "employer", null],
      ["Net Pay", "aftertax", "net"],
      ["Vacation", "other", null],
    ];
    for (const [label, section, want] of cases) assert.equal(classifyPaystubLabel(label, { section }), want, `${label} in ${section}`);
    assert.equal(classifyPaystubLabel("*BEREAVEMENT", { section: "earnings", starredUntaxed: true }), "untaxed");
    assert.equal(classifyPaystubLabel("BEREAVEMENT", { section: "earnings" }), null);
  });
});

describe("dates", () => {
  test("numeric, ISO and month-name dates", () => {
    assert.deepEqual(
      datesIn("03/14/2026 3/1/26 2026-03-08 Mar 13, 2026 14-Mar-2026 February 2 2026").map((d) => d.iso),
      ["2026-03-14", "2026-03-01", "2026-03-08", "2026-03-13", "2026-03-14", "2026-02-02"],
    );
    assert.deepEqual(datesIn("13/45/2026 02/30/2026"), []);
  });

  test("headings on one line, dates on the next", () => {
    const p = parsePaystub(paystubLinesFromText("Pay Date  Period Beginning  Period Ending\n03/14/2026  02/23/2026  03/08/2026"));
    assert.deepEqual([p.payDate, p.periodStart, p.periodEnd], ["2026-03-14", "2026-02-23", "2026-03-08"]);
  });
});

describe("layouts", () => {
  test("two boxes side by side with This period / Year to date headings (positions)", () => {
    const p = parsePaystub(
      pdf([
        [
          [20, "Acme Widgets Inc"],
          [400, "Earnings Statement"],
        ],
        [[20, "Period Beginning: 02/23/2026"]],
        [[20, "Period Ending: 03/08/2026"]],
        [[20, "Pay Date: 03/14/2026"]],
        [
          [20, "Earnings"],
          [100, "rate"],
          [140, "hours"],
          [180, "this period"],
          [250, "year to date"],
          [340, "Statutory Deductions"],
          [460, "this period"],
          [530, "year to date"],
        ],
        [
          [20, "Regular"],
          [100, "25.0000"],
          [140, "80.00"],
          [190, "2,000.00"],
          [260, "10,000.00"],
          [340, "Federal Income Tax"],
          [465, "-215.40"],
          [535, "1,077.00"],
        ],
        [
          [20, "Gross Pay"],
          [185, "$2,000.00"],
          [260, "10,000.00"],
          [340, "Social Security Tax"],
          [465, "-124.00"],
          [540, "620.00"],
        ],
        [
          [340, "Medicare Tax"],
          [470, "-29.00"],
          [540, "145.00"],
        ],
        [
          [340, "CA State Income Tax"],
          [470, "-80.12"],
          [540, "400.60"],
        ],
        [
          [340, "CA SDI"],
          [470, "-18.00"],
          [545, "90.00"],
        ],
        [
          [20, "Other Deductions"],
          [180, "this period"],
          [250, "year to date"],
        ],
        [
          [20, "401K"],
          [190, "-100.00"],
          [265, "500.00"],
        ],
        [
          [20, "Dental"],
          [195, "-10.00"],
          [270, "50.00"],
        ],
        [
          [20, "Medical"],
          [195, "-60.00"],
          [265, "300.00"],
        ],
        [
          [20, "Vision"],
          [270, "60.00"],
        ],
        [
          [20, "Life Ins"],
          [200, "-5.00"],
          [270, "25.00"],
        ],
        [
          [20, "Net Pay"],
          [185, "$1,358.48"],
        ],
        [
          [20, "Federal Taxable Wages"],
          [185, "1,830.00"],
        ],
        [
          [20, "401K ER Match"],
          [195, "50.00"],
        ],
      ]),
    );
    assert.equal(p.employer, "Acme Widgets Inc");
    assert.deepEqual([p.payDate, p.periodStart, p.periodEnd], ["2026-03-14", "2026-02-23", "2026-03-08"]);
    assert.equal(p.hasYtd, true);
    assert.deepEqual(pick(p.figures, "gross", "net", "federal", "socialSecurity", "medicare", "state", "otherTax", "retirement", "medical", "dental", "vision", "afterTax"), {
      gross: [200_000, 1_000_000],
      net: [135_848, null],
      federal: [21_540, 107_700],
      socialSecurity: [12_400, 62_000],
      medicare: [2_900, 14_500],
      state: [8_012, 40_060],
      otherTax: [1_800, 9_000],
      retirement: [10_000, 50_000],
      medical: [6_000, 30_000],
      dental: [1_000, 5_000],
      vision: [null, 6_000],
      afterTax: [500, 2_500],
    });
    assert.deepEqual(pick(p.figures, "local", "roth", "hsa", "benefits"), { local: [null, null], roth: [null, null], hsa: [null, null], benefits: [null, null] });
    assert.equal(unaccountedCents(p.figures), 0);
  });

  test("one column of label, current, year to date (OCR text)", () => {
    const p = parsePaystub(
      paystubLinesFromText(
        [
          "PAYCHEX",
          "Bright Path LLC",
          "123 Main St, Springfield, IL 62701",
          "Check Date 03/13/2026   Pay Period 02/28/2026 - 03/13/2026",
          "EARNINGS   Current   Year To Date",
          "Salary   3,000.00   15,000.00",
          "Gross Earnings   3,000.00   15,000.00",
          "WITHHOLDINGS",
          "Fed Income Tax   310.00   1,550.00",
          "Social Security   186.00   930.00",
          "Medicare   43.50   217.50",
          "IL Income Tax   141.53   707.65",
          "DEDUCTIONS",
          "Roth 401k   150.00   750.00",
          "HSA   100.00   500.00",
          "Net Pay   2,068.97   10,344.85",
        ].join("\n"),
      ),
    );
    assert.equal(p.employer, "Bright Path LLC");
    assert.deepEqual([p.payDate, p.periodStart, p.periodEnd], ["2026-03-13", "2026-02-28", "2026-03-13"]);
    assert.deepEqual(pick(p.figures, "gross", "net", "federal", "state", "roth", "hsa", "retirement"), {
      gross: [300_000, 1_500_000],
      net: [206_897, 1_034_485],
      federal: [31_000, 155_000],
      state: [14_153, 70_765],
      roth: [15_000, 75_000],
      hsa: [10_000, 50_000],
      retirement: [null, null],
    });
    assert.equal(unaccountedCents(p.figures), 0);
    assert.equal(p.found, 8);
  });

  test("a summary table (headings, then Current and YTD rows) plus the tax detail", () => {
    const p = parsePaystub(
      paystubLinesFromText(
        [
          "Sunny Day Bakery, Inc.",
          "Pay date: Mar 13, 2026   Pay period: Feb 27, 2026 - Mar 12, 2026",
          "Gross Pay  Pre-tax deductions  Taxes  Post-tax deductions  Net Pay",
          "Current  $2,400.00  $200.00  $401.20  $0.00  $1,798.80",
          "YTD  $12,000.00  $1,000.00  $2,006.00  $0.00  $8,994.00",
          "Employee Taxes  Current  YTD",
          "Federal Income Tax  $180.40  $902.00",
          "Social Security  $136.40  $682.00",
          "Medicare  $31.90  $159.50",
          "State Income Tax - CO  $52.50  $262.50",
          "Pre-tax deductions  Current  YTD",
          "401(k)  $150.00  $750.00",
          "Medical  $50.00  $250.00",
        ].join("\n"),
      ),
    );
    assert.equal(p.employer, "Sunny Day Bakery, Inc.");
    assert.deepEqual([p.payDate, p.periodStart, p.periodEnd], ["2026-03-13", "2026-02-27", "2026-03-12"]);
    assert.deepEqual(pick(p.figures, "gross", "net", "federal", "state", "retirement", "medical"), {
      gross: [240_000, 1_200_000],
      net: [179_880, 899_400],
      federal: [18_040, 90_200],
      state: [5_250, 26_250],
      retirement: [15_000, 75_000],
      medical: [5_000, 25_000],
    });
    assert.equal(unaccountedCents(p.figures), 0);
  });

  test("a box printed twice counts once; no year to date means the last amount is this period", () => {
    const p = parsePaystub(
      paystubLinesFromText(
        [
          "Employer: Northwind Traders",
          "Pay Date 2026-04-10",
          "Gross Pay  1,500.00",
          "Federal Income Tax  120.00",
          "Medicare  21.75",
          "Social Security  93.00",
          "Federal Income Tax  120.00",
          "Net Pay  1,265.25",
        ].join("\n"),
      ),
    );
    assert.equal(p.employer, "Northwind Traders");
    assert.equal(p.payDate, "2026-04-10");
    assert.equal(p.hasYtd, false);
    assert.deepEqual(pick(p.figures, "gross", "federal", "net"), { gross: [150_000, null], federal: [12_000, null], net: [126_525, null] });
    assert.equal(unaccountedCents(p.figures), 0);
  });

  test("nothing to read: no figures, no dates", () => {
    const p = parsePaystub(paystubLinesFromText("Thank you for your business\nPage 1 of 1"));
    assert.equal(p.found, 0);
    assert.equal(p.payDate, null);
    assert.equal(unaccountedCents(p.figures), null);
  });
});

describe("an earnings statement with boxes side by side, deductions before and after tax, and a split deposit", () => {
  // Made up, laid out like a large payroll provider's stub: "This" above "Period", the 401(k) at its
  // yearly limit (year to date only), a state's name as its tax line, starred pay excluded from wages.
  const rows: [number, string][][] = [
    [[40, "BLUE HERON WIDGETS"]],
    [
      [350, "Period Beg/End:"],
      [450, "03/01/2026"],
      [500, "-"],
      [510, "03/14/2026"],
    ],
    [[40, "900 RIVER RD"]],
    [
      [350, "Advice Date:"],
      [450, "03/20/2026"],
    ],
    [[40, "SPRINGFIELD, OH 45501"]],
    [[360, "PAT EXAMPLE"]],
    [[360, "42 ELM ST"]],
    [
      [160, "Hours/"],
      [210, "This"],
      [350, "Other"],
      [450, "This"],
    ],
    [
      [40, "Earnings"],
      [115, "Rate"],
      [160, "Units"],
      [210, "Period"],
      [250, "Year-to-Date"],
      [350, "Deductions"],
      [450, "Period"],
      [495, "Year-to-Date"],
    ],
    [
      [40, "REGULAR"],
      [100, "37.5000"],
      [160, "80.00"],
      [210, "3000.00"],
      [260, "70000.00"],
      [350, "Pre Tax Deductions"],
    ],
    [
      [40, "HOLIDAY"],
      [100, "40.0000"],
      [160, "10.00"],
      [210, "400.00"],
      [260, "2400.00"],
      [350, "VISION INSURANCE"],
      [455, "10.00"],
      [510, "240.00"],
    ],
    [
      [40, "GROUP LIFE"],
      [215, "5.00"],
      [265, "120.00"],
      [350, "DENTAL INSURANCE"],
      [455, "15.00"],
      [510, "360.00"],
    ],
    [
      [40, "BONUS INC"],
      [260, "5000.00"],
      [350, "HEALTH INSURANCE"],
      [450, "100.00"],
      [505, "2400.00"],
    ],
    [
      [40, "*EMPLOYER HSA"],
      [260, "1000.00"],
      [350, "HEALTHCARE SVGS"],
      [450, "150.00"],
      [505, "3600.00"],
    ],
    [
      [40, "*TRAVEL REIMB"],
      [265, "800.00"],
      [350, "ABC - 401(k)"],
      [500, "24500.00"],
    ],
    [
      [40, "Gross Pay"],
      [205, "3405.00"],
      [255, "79320.00"],
      [350, "Total Pre Tax"],
      [450, "275.00"],
      [500, "31100.00"],
    ],
    [[350, "After Tax Deductions"]],
    [
      [40, "Tax Deductions"],
      [350, "VOL BENEFITS"],
      [455, "20.00"],
      [510, "480.00"],
    ],
    [
      [40, "FEDERAL"],
      [210, "400.00"],
      [260, "9000.00"],
      [350, "LIFE INS SUPP"],
      [460, "6.00"],
      [510, "144.00"],
    ],
    [
      [40, "MEDICARE"],
      [215, "45.00"],
      [260, "1100.00"],
      [350, "Total After Tax"],
      [455, "26.00"],
      [510, "624.00"],
    ],
    [
      [40, "OREGON"],
      [210, "120.00"],
      [260, "2800.00"],
      [350, "Net Pay"],
      [445, "2344.00"],
      [500, "29871.00"],
    ],
    [
      [40, "SOCIAL SECURITY"],
      [210, "190.00"],
      [260, "4700.00"],
    ],
    [
      [40, "Total Tax Deduction"],
      [210, "755.00"],
      [255, "17600.00"],
    ],
    [
      [350, "Accruals"],
      [510, "Balance"],
    ],
    [
      [350, "VACATION"],
      [515, "40.00"],
    ],
    [
      [40, "Your Federal taxable wages for this period are: $3,130.00"],
      [350, "*Excluded from taxable wages"],
    ],
    [
      [40, "PAT EXAMPLE"],
      [250, "Checking"],
      [320, "XXXXXX4321"],
      [420, "XXXXX1111"],
      [530, "1000.00"],
    ],
    [
      [250, "Savings"],
      [320, "XXXX8765"],
      [420, "XXXXX1111"],
      [530, "1344.00"],
    ],
  ];
  /** Paperless's text: the same lines, every run of spaces collapsed to one. */
  const ocr = rows.map((cells) => cells.map(([, t]) => t).join(" ")).join("\n");

  const expectations = (p: ReturnType<typeof parsePaystub>) => {
    assert.equal(p.employer, "BLUE HERON WIDGETS");
    assert.deepEqual([p.payDate, p.periodStart, p.periodEnd], ["2026-03-20", "2026-03-01", "2026-03-14"]);
    assert.deepEqual(
      pick(p.figures, "gross", "net", "federal", "state", "socialSecurity", "medicare", "retirement", "hsa", "medical", "dental", "vision", "benefits", "afterTax"),
      {
        gross: [340_500, 7_932_000],
        net: [234_400, 2_987_100],
        federal: [40_000, 900_000],
        state: [12_000, 280_000],
        socialSecurity: [19_000, 470_000],
        medicare: [4_500, 110_000],
        retirement: [null, 2_450_000],
        hsa: [15_000, 360_000],
        medical: [10_000, 240_000],
        dental: [1_500, 36_000],
        vision: [1_000, 24_000],
        benefits: [null, null],
        afterTax: [2_600, 62_400],
      },
    );
    assert.deepEqual(pick(p.figures, "imputed", "employerHsa", "untaxed"), { imputed: [500, 12_000], employerHsa: [null, 100_000], untaxed: [null, 80_000] });
    assert.equal(unaccountedCents(p.figures), 0);
    assert.deepEqual(p.deposits, [
      { last4: "4321", cents: 100_000 },
      { last4: "8765", cents: 134_400 },
    ]);
    // Rate, hours, this period, year to date, in that order here.
    assert.deepEqual(p.earnings, [
      earning("REGULAR", { hours: "80.00", rate: "37.50", cents: 300_000, ytd: 7_000_000 }),
      earning("HOLIDAY", { hours: "10.00", rate: "40.00", cents: 40_000, ytd: 240_000 }),
      earning("GROUP LIFE", { cents: 500, ytd: 12_000 }),
      earning("BONUS INC", { ytd: 500_000 }),
      earning("EMPLOYER HSA", { ytd: 100_000, untaxed: true }),
      earning("TRAVEL REIMB", { ytd: 80_000, untaxed: true }),
    ]);
  };

  test("from the PDF (positions)", () => expectations(parsePaystub(pdf(rows))));
  test("from Paperless's text (no positions, spaces collapsed)", () => expectations(parsePaystub(paystubLinesFromText(ocr))));

  test("a lone amount that only adds up as this period's is taken as this period's", () => {
    const p = parsePaystub(
      paystubLinesFromText(
        ["Description Current YTD", "Gross Pay 1000.00 5000.00", "Federal 100.00 500.00", "Union Dues 25.00", "Medicare 14.50 72.50", "Net Pay 860.50 4302.50"].join("\n"),
      ),
    );
    assert.deepEqual(pick(p.figures, "afterTax"), { afterTax: [2_500, null] });
    assert.equal(unaccountedCents(p.figures), 0);
  });
});

describe("a direct-deposit advice: net pay printed as $0.00, the check's date, taxes and deductions in one box", () => {
  // Made up, laid out like a common payroll advice: a check number beside the employer, period dates
  // under their headings, taxes and deductions stacked on the right, deposits without account numbers
  // and the check below, with only "Date:".
  const advice = (o: { start: string; end: string; date: string; rows: [number, string][][]; after: [number, string][][]; amount: string }): [number, string][][] => [
    [
      [50, "BLUE HERON WIDGETS"],
      [499, "No. 00012345"],
    ],
    [
      [57, "EMPLOYEE NAME"],
      [335, "EMP #"],
      [384, "BASE RATE"],
      [466, "PERIOD START PERIOD END"],
    ],
    [
      [55, "EXAMPLE, PAT"],
      [334, "100200"],
      [392, "40.00"],
      [477, o.start],
      [526, o.end],
    ],
    [
      [52, "EARNINGS"],
      [330, "TAXES/DEDUCTIONS"],
    ],
    [
      [57, "DESCRIPTION"],
      [126, "HOURS"],
      [171, "RATE"],
      [212, "CURRENT"],
      [262, "YEAR TO DATE"],
      [337, "DESCRIPTION"],
      [452, "CURRENT"],
      [509, "YEAR TO DATE"],
    ],
    ...o.rows,
    ...o.after,
    [[54, "Hire Date: 01/02/20 is on file"]],
    [
      [45, "Blue Heron Widgets of Oregon"],
      [269, "First Bank"],
      [430, "No. 00012345"],
    ],
    [[45, "900 River Rd"]],
    [
      [45, "PO Box 100"],
      [491, "Date: " + o.date],
    ],
    [
      [56, "PAY"],
      [102, "VOI D"],
      [480, "$ *****" + o.amount],
    ],
  ];
  const regular = advice({
    start: "3/1/26",
    end: "3/14/26",
    date: "3/20/26",
    rows: [
      [
        [54, "REGULAR"],
        [133, "80.00"],
        [172, "40.000"],
        [218, "$3,200.00"],
        [280, "$19,200.00"],
        [334, "TAXES"],
      ],
      [
        [54, "GROUP LIFE"],
        [232, "$5.00"],
        [290, "$30.00"],
        [338, "FEDERAL"],
        [473, "400.00"],
        [524, "2,400.00"],
      ],
      [
        [54, "TRAVEL REIMB"],
        [224, "$250.00"],
        [284, "$250.00"],
        [338, "SOCIAL SECURITY"],
        [473, "190.00"],
        [528, "1,140.00"],
      ],
      [
        [54, "EMPLOYER HSA"],
        [284, "$1,000.00"],
        [338, "MEDICARE"],
        [477, "45.00"],
        [528, "270.00"],
      ],
      [
        [338, "OREGON"],
        [473, "120.00"],
        [528, "720.00"],
      ],
      [[334, "PRE TAX DEDUCTIONS"]],
      [
        [338, "HEALTH INSURANCE"],
        [473, "100.00"],
        [528, "600.00"],
      ],
      [
        [338, "ABC - 401(k)"],
        [467, "300.00"],
        [524, "1,800.00"],
      ],
      [[334, "AFTER TAX DEDUCTIONS"]],
      [
        [338, "SAMPLE FUND"],
        [477, "15.00"],
        [538, "15.00"],
      ],
    ],
    after: [
      [
        [55, "Total Gross"],
        [215, "$3,205.00"],
        [272, "$20,230.00"],
        [365, "BENEFIT TOTALS"],
      ],
      [
        [55, "Taxable Gross"],
        [215, "$2,805.00"],
        [277, "$16,830.00"],
      ],
      [
        [372, "HOURS TYPE"],
        [487, "AVAILABLE"],
      ],
      [
        [55, "Total Deduction"],
        [215, "$1,170.00"],
        [277, "$6,945.00"],
      ],
      [
        [55, "Total Net"],
        [232, "$0.00"],
        [277, "$12,505.00"],
        [374, "VACATION"],
        [507, "130.00"],
      ],
      [
        [54, "CHECKING"],
        [151, "$1,000.00"],
      ],
      [
        [54, "CHECKING"],
        [151, "$1,280.00"],
      ],
    ],
    amount: "2,280.00",
  });
  const ocr = (rows: [number, string][][]) => paystubLinesFromText(rows.map((cells) => cells.map(([, t]) => t).join(" ")).join("\n"));

  const expectations = (p: ReturnType<typeof parsePaystub>) => {
    assert.equal(p.employer, "BLUE HERON WIDGETS");
    assert.deepEqual([p.payDate, p.periodStart, p.periodEnd], ["2026-03-20", "2026-03-01", "2026-03-14"]);
    assert.deepEqual(pick(p.figures, "gross", "net", "federal", "state", "retirement", "medical", "afterTax", "imputed", "employerHsa", "untaxed"), {
      gross: [320_500, 2_023_000],
      net: [228_000, 1_250_500],
      federal: [40_000, 240_000],
      state: [12_000, 72_000],
      retirement: [30_000, 180_000],
      medical: [10_000, 60_000],
      afterTax: [1_500, 1_500],
      imputed: [500, 3_000],
      employerHsa: [null, 100_000],
      untaxed: [25_000, 25_000],
    });
    // The reimbursement is paid on top of gross pay: the stub still adds up.
    assert.equal(unaccountedCents(p.figures), 0);
    assert.equal(grossCountsUntaxed(p.figures), false);
    assert.deepEqual(p.deposits, [
      { last4: null, cents: 100_000 },
      { last4: null, cents: 128_000 },
    ]);
    // Hours, rate, this period, year to date, in that order here; the reimbursement is paid on top of gross.
    assert.deepEqual(p.earnings, [
      earning("REGULAR", { hours: "80.00", rate: "40.00", cents: 320_000, ytd: 1_920_000 }),
      earning("GROUP LIFE", { cents: 500, ytd: 3_000 }),
      earning("TRAVEL REIMB", { cents: 25_000, ytd: 25_000, untaxed: true }),
      earning("EMPLOYER HSA", { ytd: 100_000 }),
    ]);
  };
  test("from the PDF (positions)", () => expectations(parsePaystub(pdf(regular))));
  test("from Paperless's text (no positions, spaces collapsed)", () => expectations(parsePaystub(ocr(regular))));

  test("a check for a reimbursement alone: no gross, one deposit; a misprinted period is left out", () => {
    const stub = advice({
      start: "6/12/25",
      end: "6/12/25",
      date: "6/12/26",
      rows: [
        [
          [54, "REGULAR"],
          [280, "$40,000.00"],
          [334, "TAXES"],
        ],
        [
          [54, "TRAVEL REIMB"],
          [224, "$400.00"],
          [284, "$650.00"],
          [338, "FEDERAL"],
          [528, "5,000.00"],
        ],
      ],
      after: [
        [
          [55, "Total Gross"],
          [232, "$0.00"],
          [277, "$40,000.00"],
        ],
        [
          [55, "Total Net"],
          [232, "$0.00"],
          [277, "$35,650.00"],
        ],
        [
          [54, "CHECKING"],
          [156, "$400.00"],
        ],
      ],
      amount: "400.00",
    });
    for (const p of [parsePaystub(pdf(stub)), parsePaystub(ocr(stub))]) {
      assert.deepEqual([p.payDate, p.periodStart, p.periodEnd], ["2026-06-12", null, null]);
      assert.deepEqual(pick(p.figures, "gross", "net", "untaxed", "federal"), { gross: [0, 4_000_000], net: [40_000, 3_565_000], untaxed: [40_000, 65_000], federal: [null, 500_000] });
      assert.equal(unaccountedCents(p.figures), 0);
      assert.deepEqual(p.deposits, []);
      assert.deepEqual(p.earnings, [earning("REGULAR", { ytd: 4_000_000 }), earning("TRAVEL REIMB", { cents: 40_000, ytd: 65_000, untaxed: true })]);
    }
  });

  test("a reimbursement alone on an earnings statement: the gross pay is the year's only", () => {
    const p = parsePaystub(
      paystubLinesFromText(
        [
          "Advice Date: 12/04/2026",
          "Earnings Rate Units Period Year-to-Date Deductions Period Year-to-Date",
          "*TOOL REIMB 50.00 1200.00 Pre Tax Deductions",
          "REGULAR 90000.00 VISION INSURANCE 300.00",
          "Gross Pay 90000.00",
          "Net Pay 50.00 70000.00",
          "*Excluded from taxable wages",
        ].join("\n"),
      ),
    );
    assert.deepEqual(pick(p.figures, "gross", "net", "untaxed", "vision"), { gross: [0, 9_000_000], net: [5_000, 7_000_000], untaxed: [5_000, 120_000], vision: [null, 30_000] });
    assert.equal(unaccountedCents(p.figures), 0);
  });

  test("a deduction with a name nobody knows counts only when the stub adds up with it", () => {
    const stub = (amount: string) => parsePaystub(paystubLinesFromText(["Gross Pay 1000.00", "After Tax Deductions", "SAMPLE FUND " + amount, "Net Pay 975.00"].join("\n")));
    assert.deepEqual(pick(stub("25.00").figures, "afterTax"), { afterTax: [2_500, null] });
    assert.deepEqual(pick(stub("40.00").figures, "afterTax"), { afterTax: [null, null] });
  });

  test("a real net pay stays, whatever the deposits under it come to", () => {
    const p = parsePaystub(paystubLinesFromText(["Gross Pay 1000.00", "Federal 100.00", "Net Pay 900.00", "Savings 200.00", "Checking 600.00"].join("\n")));
    assert.deepEqual(pick(p.figures, "net"), { net: [90_000, null] });
    assert.deepEqual(p.deposits, []);
  });
});

describe("earnings lines", () => {
  const read = (...lines: string[]) => parsePaystub(paystubLinesFromText(lines.join("\n"))).earnings;
  const gross = (cents: number): PaystubFigures => ({ ...emptyFigures(), gross: { current: cents, ytd: null } });

  test("kept only when they come to the gross pay", () => {
    const lines = ["Earnings Hours Rate Current YTD", "Regular 40.00 25.00 1000.00 9000.00", "Overtime 4.00 37.50 150.00 300.00"];
    assert.deepEqual(read(...lines, "Gross Pay 1150.00 9300.00"), [
      earning("Regular", { hours: "40.00", rate: "25.00", cents: 100_000, ytd: 900_000 }),
      earning("Overtime", { hours: "4.00", rate: "37.50", cents: 15_000, ytd: 30_000 }),
    ]);
    assert.deepEqual(read(...lines, "Gross Pay 1400.00 9550.00"), []);
    assert.deepEqual(read(...lines), []);
  });

  test("a salary has no hours or rate; pay taken back is negative", () => {
    assert.deepEqual(read("Earnings Current YTD", "Salary 2,500.00 30,000.00", "Retro Adjustment -100.00 50.00", "Gross Pay 2,400.00 30,050.00"), [
      earning("Salary", { cents: 250_000, ytd: 3_000_000 }),
      earning("Retro Adjustment", { cents: -10_000, ytd: 5_000 }),
    ]);
  });

  test("imputed income, the employer's HSA money and reimbursements may be in the gross pay or beside it", () => {
    const pay = earning("Regular", { cents: 100_000 });
    const life = earning("Group Life", { cents: 500 });
    const reimb = earning("Reimbursement", { cents: 2_000, untaxed: true });
    for (const total of [102_500, 102_000, 100_500, 100_000]) assert.equal(earningsAddUp([pay, life, reimb], gross(total)), true, String(total));
    assert.equal(earningsAddUp([pay, life, reimb], gross(101_000)), false);
    assert.equal(earningsAddUp([], gross(0)), false);
    assert.equal(earningsAddUp([pay], emptyFigures()), false);
  });
});
