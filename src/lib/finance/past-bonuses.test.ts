import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import { emptyFigures, type PaystubEarning } from "@/lib/import/paystub";
import { bonusMonths, pastBonuses, type PastBonus } from "./past-bonuses";
import type { PayStub } from "./pay-history";

// Every stub here is made up: invented employers and amounts.

const line = (label: string, cents: number): PaystubEarning => ({ label, hours: null, rate: null, cents, ytd: null, untaxed: false });

let n = 0;
function stub(payDate: ISODate, net: number, earnings: PaystubEarning[], o: { employer?: string; gross?: number; bare?: boolean } = {}): PayStub {
  const figures = emptyFigures();
  figures.gross = { current: o.gross ?? earnings.reduce((s, e) => s + (e.cents ?? 0), 0), ytd: null };
  figures.net = { current: net, ytd: null };
  return { id: `s${++n}`, employer: o.employer ?? "Blue Heron Widgets", payDate, figures, earnings: o.bare ? [] : earnings };
}
const usual = (payDate: ISODate, net = 140_000, o: { employer?: string } = {}) => stub(payDate, net, [line("REGULAR", 200_000)], o);

describe("past bonuses", () => {
  test("what's kept is what the check paid beyond a usual one", () => {
    // 100,000 of bonus, 52,000 more in the bank.
    const list = pastBonuses([usual("2026-02-06"), stub("2026-02-20", 192_000, [line("REGULAR", 200_000), line("ANNUAL BONUS", 100_000)]), usual("2026-03-06")]);
    assert.deepEqual(list, [{ date: "2026-02-20", labels: ["ANNUAL BONUS"], cents: 100_000, takeHome: 52_000 }]);
  });

  test("one check out of line doesn't decide it: the middle of the nearest", () => {
    const list = pastBonuses([
      usual("2026-01-23"),
      usual("2026-02-06", 175_000), // no insurance taken that time
      stub("2026-02-20", 192_000, [line("REGULAR", 200_000), line("TEAM INCENTIVE", 100_000)]),
      usual("2026-03-06"),
    ]);
    assert.equal(list[0].takeHome, 52_000);
  });

  test("a check that is only a bonus tells it directly", () => {
    const list = pastBonuses([stub("2026-02-20", 61_000, [line("Retention Bonus", 100_000)])]);
    assert.equal(list[0].takeHome, 61_000);
  });

  test("unknown without a usual check nearby, or when the bonus isn't what makes the difference", () => {
    const paid = (gross?: number) => stub("2026-02-20", 192_000, [line("REGULAR", 200_000), line("BONUS", 100_000)], { gross });
    assert.equal(pastBonuses([usual("2025-06-06"), paid()])[0].takeHome, null);
    // Half the usual hours that time: the rest of the check moved too.
    const short = stub("2026-02-20", 130_000, [line("REGULAR", 100_000), line("BONUS", 100_000)]);
    assert.equal(pastBonuses([usual("2026-02-06"), short])[0].takeHome, null);
    // More kept than was paid: not comparable.
    assert.equal(pastBonuses([usual("2026-02-06", 60_000), paid()])[0].takeHome, null);
  });

  test("only checks of the same job compare, and a second copy counts once", () => {
    const paid = stub("2026-02-20", 192_000, [line("REGULAR", 200_000), line("BONUS", 100_000)]);
    const copy = { ...paid, id: "copy" };
    const list = pastBonuses([usual("2026-02-06", 100_000, { employer: "Tall Pine Books" }), usual("2026-03-06"), paid, copy]);
    assert.equal(list.length, 1);
    assert.equal(list[0].takeHome, 52_000);
  });

  test("a stub without its lines isn't read as a usual check", () => {
    const bare = stub("2026-02-06", 190_000, [line("x", 299_000)], { bare: true });
    const list = pastBonuses([bare, stub("2026-02-20", 192_000, [line("REGULAR", 200_000), line("BONUS", 100_000)])]);
    assert.equal(list[0].takeHome, null);
  });
});

describe("the months bonuses come in", () => {
  const paid = (date: ISODate, cents: number, takeHome: number | null = Math.round(cents / 2), label = "BONUS"): PastBonus => ({ date, labels: [label], cents, takeHome });

  test("grouped by month, the next one first, newest year first", () => {
    const months = bonusMonths([paid("2025-02-14", 100), paid("2025-04-25", 60), paid("2026-02-13", 200), paid("2026-04-24", 80)], "2026-12");
    assert.deepEqual(
      months.map((m) => [m.month, m.next, m.years.map((y) => [y.year, y.cents])]),
      [
        [2, "2027-02", [[2026, 200], [2025, 100]]],
        [4, "2027-04", [[2026, 80], [2025, 60]]],
      ],
    );
    assert.equal(bonusMonths([], "2026-12").length, 0);
  });

  test("this month is the next one until it's paid", () => {
    assert.equal(bonusMonths([paid("2025-02-14", 100)], "2026-02")[0].next, "2026-02");
    assert.equal(bonusMonths([paid("2025-02-14", 100), paid("2026-02-13", 100)], "2026-02")[0].next, "2027-02");
  });

  test("one not paid for over two years has ended", () => {
    assert.equal(bonusMonths([paid("2024-11-15", 100)], "2026-12").length, 0);
    assert.equal(bonusMonths([paid("2024-12-15", 100)], "2026-12").length, 1);
  });

  test("two in one month are one year's; a small one without a share of its own takes the other's", () => {
    const [m] = bonusMonths([paid("2026-02-13", 100_000, 52_000), paid("2026-02-27", 1_000, null, "STIPEND")], "2026-12");
    assert.deepEqual(m.years, [{ year: 2026, dates: ["2026-02-13", "2026-02-27"], labels: ["BONUS", "STIPEND"], cents: 101_000, takeHome: 52_520 }]);
    const [none] = bonusMonths([paid("2026-02-13", 100_000, null)], "2026-12");
    assert.equal(none.years[0].takeHome, null);
  });

  test("five years at most", () => {
    const years = Array.from({ length: 8 }, (_, i) => paid(addDays("2026-02-13", -365 * i), 100));
    assert.equal(bonusMonths(years, "2026-12")[0].years.length, 5);
  });
});
