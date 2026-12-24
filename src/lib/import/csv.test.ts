import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  cardSignsLookReversed,
  futureDatedProblem,
  mapBalances,
  mapTransactions,
  notCsv,
  decodeCsv,
  detectDateFormats,
  parseCsv,
  splitProblems,
  startsWithData,
  writesDecimalComma,
  type DayRow,
} from "@/lib/import/csv";

/** A card export with no column names, tab-separated, "$-25.00" for money paid back (synthetic rows). */
const HEADERLESS = [
  "\ufeff10/30/2026\t$-25.00\tTEST STORE, SPRINGFIELD, OH\treturn",
  "11/12/2026\t$-40.00\tAUTOPAY PAYMENT          SPRINGFIELD    IL\tpayment",
  "11/10/2026\t$90.00\tTESTSTORE.COM, 800-TEST\tpurchase",
  "11/20/2026\t$0.00\tINTEREST CHARGE ON PURCHASES\tinterest charged",
].join("\n");

const MAPPING = { date: "#1", amount: "#2", description: "#3" };
test("a file that writes 1.234,56 is told from one that writes 1,234.56", () => {
  assert.equal(writesDecimalComma(["12,50", "-1.234,56", "", "7"]), true);
  assert.equal(writesDecimalComma(["Total", "12,50"]), true);
  assert.equal(writesDecimalComma(["12.50", "1,234.56"]), false);
  assert.equal(writesDecimalComma(["1.234", "7"]), false, "could be either");
  assert.equal(writesDecimalComma(["12,50", "12.50"]), false, "neither fits all");
  assert.equal(writesDecimalComma([]), false);
});

const OPTS = { hasHeader: false, dateFormat: "MM/DD/YYYY", amountMode: "single", invertAmounts: true, decimalComma: false } as const;

describe("rows dated in the future", () => {
  test("today and tomorrow pass, later days are refused", () => {
    assert.equal(futureDatedProblem(["2026-03-01", "2026-03-10", "2026-03-11"], "2026-03-10"), null);
    const problem = futureDatedProblem(["2026-03-14", "2026-03-12", "2026-03-01"], "2026-03-10");
    assert.match(problem ?? "", /^2 rows are dated after today \(the first on 2026-03-12\)/);
    assert.match(futureDatedProblem(["2027-01-01"], "2026-12-30") ?? "", /^1 row is dated after today/);
  });
});

describe("a file's letters", () => {
  const latin = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
  test("UTF-8 with or without its mark, UTF-16 with one, else Windows-1252", () => {
    const text = "Date,Payee\n2026-03-01,Café Zoë\n";
    const utf8 = new TextEncoder().encode(text);
    assert.equal(decodeCsv(utf8), text);
    assert.equal(decodeCsv(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8])), text);
    assert.equal(decodeCsv(latin(text)), text);
    assert.equal(decodeCsv(Uint8Array.from([0x80, 0x35])), "€5");
    const wide = (first: number[], order: (c: number) => number[]) => Uint8Array.from([...first, ...[...text].flatMap((c) => order(c.charCodeAt(0)))]);
    assert.equal(decodeCsv(wide([0xff, 0xfe], (c) => [c & 255, c >> 8])), text);
    assert.equal(decodeCsv(wide([0xfe, 0xff], (c) => [c >> 8, c & 255])), text);
  });
});

describe("quotes", () => {
  test("a quoted field may hold commas, quotes and line breaks", () => {
    assert.deepEqual(parseCsv('a,"b, ""c""\nd",e\n"f" ,g,h').rows, [["a", 'b, "c"\nd', "e"], ["f ", "g", "h"]]);
    assert.deepEqual(parseCsv('a,"two\nlines" ,b').rows, [["a", "two\nlines ", "b"]]);
  });
  test("one that never closes doesn't swallow the rows after it", () => {
    assert.deepEqual(parseCsv('2026-03-01,"ACME 5in pipe,5.00\n2026-03-02,Next,6.00\n2026-03-03,Last,7.00').rows, [
      ["2026-03-01", '"ACME 5in pipe', "5.00"],
      ["2026-03-02", "Next", "6.00"],
      ["2026-03-03", "Last", "7.00"],
    ]);
  });
  test("nor when later rows have quotes of their own", () => {
    assert.deepEqual(parseCsv('1,"ACME,5.00\n2,"Next, Inc",6.00\n3,"Last",7.00\n').rows, [
      ["1", '"ACME', "5.00"],
      ["2", "Next, Inc", "6.00"],
      ["3", "Last", "7.00"],
    ]);
  });
});

describe("files without column names", () => {
  test("a first row holding a date or an amount is data, however its sign is written", () => {
    for (const amount of ["$12.34", "$-25.00", "-$25.00", "- $25.00", "($25.00)", "$(25.00)", "25.00-", "12.00 CR", "12,50 €", ".25", "1,200.00"]) {
      assert.ok(startsWithData(["Something", amount]), amount);
    }
    for (const date of ["10/31/2026", "2026-10-31", "31.10.2026"]) assert.ok(startsWithData([date, "Something"]), date);
  });

  test("column names are not data", () => {
    assert.equal(startsWithData(["Transaction Date", "Post Date", "Description", "Category", "Amount ($)", "Balance (USD)"]), false);
    assert.equal(startsWithData(["Date", "", "#3", "-", "1st line", "Card No."]), false);
  });

  test("every row is read, the first included, and a $0.00 row isn't called unreadable", () => {
    const { rows, delimiter } = parseCsv(HEADERLESS);
    assert.equal(delimiter, "\t");
    assert.ok(startsWithData(rows[0]));
    const m = mapTransactions(rows, MAPPING, OPTS);
    assert.deepEqual(m.rows.map((r) => r.amountCents), [2500, 4000, -9000]);
    assert.deepEqual(splitProblems(m.problems), { unreadable: [], zeros: 1 });
  });

  test("a row that really can't be read still counts as one", () => {
    const m = mapTransactions([["11/20/2026", "n/a", "SOMETHING"], ["Total", "$5.00", "SOMETHING"], ["11/21/2026", "$0.00", "SOMETHING"]], MAPPING, OPTS);
    const { unreadable, zeros } = splitProblems(m.problems);
    assert.deepEqual([unreadable.map((p) => p.line), zeros], [[1, 2], 1]);
  });
});

describe("a card's signs", () => {
  const { rows } = parseCsv(HEADERLESS);

  test("payments coming out as spending means they are reversed", () => {
    assert.equal(cardSignsLookReversed(mapTransactions(rows, MAPPING, { ...OPTS, invertAmounts: false }).rows), true);
    assert.equal(cardSignsLookReversed(mapTransactions(rows, MAPPING, OPTS).rows), false);
  });

  test("without a payment, only a file that is all money in", () => {
    const row = (description: string, amountCents: number) => ({ description, amountCents });
    assert.equal(cardSignsLookReversed([row("COFFEE", 500), row("GROCERY", 900)]), true);
    assert.equal(cardSignsLookReversed([row("COFFEE", -500), row("REFUND", 900)]), false);
    assert.equal(cardSignsLookReversed([row("LATE PAYMENT FEE", -2900), row("COFFEE", -500)]), false, "a fee isn't a payment");
    assert.equal(cardSignsLookReversed([row("AUTOPAY PAYMENT", 25000)]), false, "only a payment, the right way round");
    assert.equal(cardSignsLookReversed([]), false);
  });
});

describe("daily balances", () => {
  // November 3 went from 100 to 90, then to 70 at the end of the day.
  const NEWEST_FIRST = [["11/04/2026", "65.00"], ["11/03/2026", "70.00"], ["11/03/2026", "90.00"], ["11/02/2026", "100.00"]];
  const read = (rows: string[][], dayRow?: DayRow) => {
    const m = mapBalances(rows, { date: "#1", balance: "#2" }, { hasHeader: false, dateFormat: "MM/DD/YYYY", decimalComma: false, negate: false, dayRow });
    return { ...m, days: m.rows.map((r) => [r.date, r.balanceCents]) };
  };
  const RIGHT = [["2026-11-02", 10000], ["2026-11-03", 7000], ["2026-11-04", 6500]];

  test("a day's last balance counts, whichever way the file runs", () => {
    const newest = read(NEWEST_FIRST);
    assert.deepEqual([newest.days, newest.fileDayRow, newest.severalDays], [RIGHT, "top", 1]);
    const oldest = read([...NEWEST_FIRST].reverse());
    assert.deepEqual([oldest.days, oldest.fileDayRow, oldest.severalDays], [RIGHT, "bottom", 1]);
  });

  test("the person's choice wins over the file's order", () => {
    assert.deepEqual(read(NEWEST_FIRST, "bottom").days[1], ["2026-11-03", 9000]);
  });

  test("one day alone shows no order", () => {
    const m = read([["11/03/2026", "70.00"], ["11/03/2026", "90.00"]]);
    assert.deepEqual([m.fileDayRow, m.severalDays], [null, 1]);
  });

  test("one row out of place doesn't turn the order around, and the same balance twice is no question", () => {
    const m = read([["11/05/2026", "50.00"], ["11/03/2026", "70.00"], ["11/03/2026", "70.00"], ["11/04/2026", "65.00"], ["11/02/2026", "100.00"], ["11/01/2026", "110.00"]]);
    assert.deepEqual([m.fileDayRow, m.severalDays], ["top", 0]);
  });

  test("a row whose balance can't be read is left out of the day", () => {
    const m = read([["11/04/2026", "65.00"], ["11/03/2026", "pending"], ["11/03/2026", "70.00"], ["11/03/2026", "90.00"], ["11/02/2026", "100.00"]]);
    assert.deepEqual(m.days, RIGHT);
    assert.deepEqual(m.problems.map((p) => p.line), [2]);
  });
});

test("a workbook or a picture isn't read as rows; text of every kind is", () => {
  const bytes = (...b: number[]) => new Uint8Array(b);
  assert.match(notCsv(bytes(0x50, 0x4b, 3, 4, 20, 0)) ?? "", /Excel/);
  assert.match(notCsv(bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1)) ?? "", /Excel/);
  assert.match(notCsv(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16)) ?? "", /isn't a CSV/);
  assert.equal(notCsv(new TextEncoder().encode("Date,Amount\n2026-01-01,5.00")), null);
  assert.equal(notCsv(bytes(0xff, 0xfe, 0x44, 0, 0x61, 0)), null, "UTF-16 has zeros of its own");
  assert.equal(notCsv(bytes(0x43, 0x61, 0x66, 0xe9, 0x2c)), null);
});

test("dates that fit both ways: more of them decide, and dots mean day first", () => {
  assert.deepEqual(detectDateFormats(["02/03/2026", "05/03/2026", "09/03/2026"]), ["MM/DD/YYYY", "DD/MM/YYYY"]);
  assert.equal(detectDateFormats(["02/03/2026", "05/03/2026", "09/03/2026", "03/04/2026", "08/04/2026", "21/04/2026"])[0], "DD/MM/YYYY");
  assert.deepEqual(detectDateFormats(["01.02.2026", "03.02.2026"]), ["DD/MM/YYYY", "MM/DD/YYYY"]);
});
