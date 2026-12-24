import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ISODate } from "@/lib/dates";
import { emptyFigures, type PaystubField } from "@/lib/import/paystub";
import {
  beforeHistory,
  byEmployer,
  employerKey,
  expectedW2,
  inPayOrder,
  knownEmployerName,
  matchDeposits,
  retirementStatus,
  samePaystub,
  sameStubReadAgain,
  stubGaps,
  type DepositCandidate,
  type StubForMath,
} from "./paystubs";

// Synthetic stubs: made-up employers and amounts.

let n = 0;
function stub(payDate: string, cur: Partial<Record<PaystubField, number>>, ytd: Partial<Record<PaystubField, number>> = {}, employer = "Acme Widgets Inc"): StubForMath {
  const figures = emptyFigures();
  for (const [k, v] of Object.entries(cur)) figures[k as PaystubField].current = v;
  for (const [k, v] of Object.entries(ytd)) figures[k as PaystubField].ytd = v;
  return { id: `s${++n}`, employer, payDate: payDate as ISODate, figures };
}

describe("employers", () => {
  test("names that differ only in punctuation and suffix are one employer", () => {
    assert.equal(employerKey("Acme Widgets, Inc."), employerKey("ACME WIDGETS INC"));
    assert.notEqual(employerKey("Acme Widgets"), employerKey("Acme Gadgets"));
    const groups = byEmployer([
      stub("2026-01-09", { gross: 1 }),
      stub("2026-02-06", { gross: 1 }, {}, "Bright Path LLC"),
      stub("2026-01-23", { gross: 1 }, {}, "ACME WIDGETS, INC."),
    ]);
    assert.deepEqual(
      groups.map((g) => [g.employer, g.stubs.map((s) => s.payDate)]),
      [
        ["Bright Path LLC", ["2026-02-06"]],
        ["ACME WIDGETS, INC.", ["2026-01-09", "2026-01-23"]],
      ],
    );
  });
});

describe("checks paid the same day", () => {
  /** The same stubs in every order they can be added in. */
  const everyOrder = <T,>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => everyOrder([...list.slice(0, i), ...list.slice(i + 1)]).map((r) => [x, ...r])));
  const names = (stubs: StubForMath[], ids: Map<string, string>) => inPayOrder(stubs).map((s) => ids.get(s.id)).join(" ");

  test("go in the order the year to date carries on, whichever was added first", () => {
    // June 14: the regular check, a $500 bonus, then $200 taken back (its year to date is lower again).
    const may = stub("2026-05-31", { gross: 100_000 }, { gross: 100_000 });
    const regular = stub("2026-06-14", { gross: 100_000 }, { gross: 200_000 });
    const bonus = stub("2026-06-14", { gross: 50_000 }, { gross: 250_000 });
    const back = stub("2026-06-14", { gross: -20_000 }, { gross: 230_000 });
    const july = stub("2026-07-05", { gross: 100_000 }, { gross: 330_000 });
    const ids = new Map([[may.id, "may"], [regular.id, "regular"], [bonus.id, "bonus"], [back.id, "back"], [july.id, "july"]]);
    for (const order of everyOrder([may, regular, bonus, back, july])) assert.equal(names(order, ids), "may regular bonus back july");
    // Without the checks before them, they still follow each other.
    for (const order of everyOrder([regular, bonus, back])) assert.equal(names(order, ids), "regular bonus back");
  });

  test("one that prints no year to date goes where the others' leave room for it; other employers stay apart", () => {
    const first = stub("2026-01-09", { gross: 30_000 });
    const second = stub("2026-01-09", { gross: 100_000 }, { gross: 130_000 });
    const elsewhere = stub("2026-01-09", { gross: 70_000 }, { gross: 70_000 }, "Bright Path LLC");
    const ids = new Map([[first.id, "first"], [second.id, "second"], [elsewhere.id, "elsewhere"]]);
    for (const order of everyOrder([first, second, elsewhere])) assert.equal(names(order, ids), "first second elsewhere");
    // Paid after the one that prints it: nothing counts it yet.
    const later = stub("2026-01-09", { gross: 100_000 }, { gross: 100_000 });
    for (const order of everyOrder([first, later])) assert.equal(expectedW2(order)?.wages, 130_000);
  });

  test("every year's figure counts both, in whatever order they were added", () => {
    const regular = stub("2026-06-12", { gross: 100_000, retirement: 10_000 }, { gross: 100_000, retirement: 10_000 });
    const bonus = stub("2026-06-12", { gross: 50_000, retirement: 5_000 }, { gross: 150_000, retirement: 15_000 });
    for (const order of [[regular, bonus], [bonus, regular]]) {
      assert.equal(expectedW2(order)?.wages, 135_000);
      assert.equal(retirementStatus(order)?.deferredCents, 15_000);
      assert.deepEqual(stubGaps(order), []);
      assert.deepEqual(byEmployer(order)[0].stubs.map((s) => s.id), [regular.id, bonus.id]);
    }
  });
});

describe("the W-2 a year of stubs points to", () => {
  test("a line without its year to date counts by its amounts, beside lines that print one", () => {
    // $100 pre-tax and $50 Roth a check; the last stub leaves out the pre-tax year to date.
    const stubs = [
      stub("2026-01-09", { gross: 100_000, retirement: 10_000, roth: 5_000 }, { gross: 100_000, retirement: 10_000, roth: 5_000 }),
      stub("2026-01-23", { gross: 100_000, retirement: 10_000, roth: 5_000 }, { gross: 200_000, roth: 10_000 }),
    ];
    const w2 = expectedW2(stubs);
    assert.deepEqual([w2?.wages, w2?.retirement, w2?.roth, w2?.basis], [180_000, 20_000, 10_000, "ytd"]);
    assert.equal(retirementStatus(stubs)?.deferredCents, 30_000);
    // A stub after them that prints no year to date at all is counted too.
    assert.equal(expectedW2([...stubs, stub("2026-02-06", { gross: 100_000 })])?.wages, 280_000);
  });

  test("from the latest stub's year to date: pre-tax deductions come off box 1, only HSA and benefits off box 3", () => {
    const w2 = expectedW2([
      stub("2026-12-18", { gross: 200_000 }, {
        gross: 5_200_000,
        federal: 560_000,
        socialSecurity: 310_000,
        medicare: 72_500,
        state: 208_000,
        retirement: 260_000,
        roth: 50_000,
        hsa: 80_000,
        benefits: 156_000,
      }),
      stub("2026-06-05", { gross: 200_000 }, { gross: 2_400_000 }),
    ]);
    assert.ok(w2);
    assert.equal(w2.basis, "ytd");
    assert.equal(w2.asOf, "2026-12-18");
    assert.equal(w2.wages, 5_200_000 - 260_000 - 80_000 - 156_000);
    assert.equal(w2.socialSecurityWages, 5_200_000 - 80_000 - 156_000);
    assert.equal(w2.medicareWages, w2.socialSecurityWages);
    assert.deepEqual([w2.federal, w2.socialSecurity, w2.medicare, w2.state, w2.local, w2.roth], [560_000, 310_000, 72_500, 208_000, 0, 50_000]);
  });

  test("without a year to date, the stubs are added up", () => {
    const w2 = expectedW2([stub("2026-01-09", { gross: 150_000, federal: 12_000 }), stub("2026-01-23", { gross: 150_000, federal: 12_000 })]);
    assert.equal(w2?.basis, "sum");
    assert.equal(w2?.wages, 300_000);
    assert.equal(w2?.federal, 24_000);
    assert.equal(expectedW2([]), null);
  });
});

describe("missing stubs", () => {
  test("a year to date that grows by more than the stub's own pay", () => {
    const gaps = stubGaps([
      stub("2026-01-23", { gross: 200_000 }, { gross: 400_000 }),
      stub("2026-02-06", { gross: 200_000 }, { gross: 600_000 }),
      stub("2026-03-06", { gross: 200_000 }, { gross: 1_000_000 }),
      stub("2026-03-20", { gross: 200_000 }),
    ]);
    assert.deepEqual(gaps, [
      { grossCents: 200_000, after: null, before: "2026-01-23" },
      { grossCents: 200_000, after: "2026-02-06", before: "2026-03-06" },
    ]);
  });

  test("a complete run has none", () => {
    assert.deepEqual(stubGaps([stub("2026-01-09", { gross: 200_000 }, { gross: 200_000 }), stub("2026-01-23", { gross: 200_000 }, { gross: 400_000 })]), []);
  });
});

describe("the deposit", () => {
  const c = (id: string, date: string, amountCents: number, accountId = "chk", more: Partial<DepositCandidate> = {}): DepositCandidate => ({
    id,
    date: date as ISODate,
    amountCents,
    accountId,
    ...more,
  });
  const ids = (m: ReturnType<typeof matchDeposits>) => m.map((d) => d.found?.id ?? null);

  test("one deposit of exactly the net pay, the closest to the pay date", () => {
    const got = matchDeposits(135_848, "2026-03-13", null, [c("far", "2026-03-17", 135_848), c("near", "2026-03-12", 135_848), c("other", "2026-03-13", 135_000)]);
    assert.deepEqual(ids(got), ["near"]);
  });

  test("outside the window or already taken doesn't match", () => {
    assert.deepEqual(matchDeposits(100_000, "2026-03-13", null, [c("early", "2026-03-09", 100_000), c("late", "2026-03-19", 100_000)]), []);
    assert.deepEqual(matchDeposits(100_000, "2026-03-13", null, [c("a", "2026-03-13", 100_000)], new Set(["a"])), []);
  });

  test("pay split between two accounts, without the stub saying so", () => {
    const got = matchDeposits(150_000, "2026-03-13", null, [c("chk", "2026-03-13", 100_000, "checking"), c("sav", "2026-03-13", 50_000, "savings"), c("x", "2026-03-13", 70_000, "checking")]);
    assert.deepEqual(ids(got).sort(), ["chk", "sav"]);
    assert.deepEqual(matchDeposits(null, "2026-03-13", null, [c("a", "2026-03-13", 100_000)]), []);
  });

  test("the stub's split: each line in the account with its digits; one not in these accounts is shown as missing", () => {
    const split = [
      { last4: "4321", cents: 100_000 },
      { last4: "8765", cents: 134_400 },
    ];
    const got = matchDeposits(234_400, "2026-03-20", split, [
      c("wrong-account", "2026-03-20", 100_000, "other", { accountDigits: ["9999"] }),
      c("right", "2026-03-21", 100_000, "chk", { accountDigits: ["321"] }),
      c("unnamed", "2026-03-20", 134_400, "sav"),
    ]);
    assert.deepEqual(ids(got), ["right", "unnamed"]);
    assert.deepEqual(
      got.map((d) => [d.amountCents, d.last4]),
      [
        [100_000, "4321"],
        [134_400, "8765"],
      ],
    );
    const half = matchDeposits(234_400, "2026-03-20", split, [c("right", "2026-03-20", 100_000, "chk", { accountDigits: ["4321"] })]);
    assert.deepEqual(ids(half), ["right", null]);
  });

  test("parts of the same amount: one never takes the deposit another needs, and they stay in the stub's order", () => {
    const inA = c("a", "2026-03-20", 10_000, "chk", { accountDigits: ["1111"] });
    const inB = c("b", "2026-03-20", 10_000, "sav", { accountDigits: ["2222"] });
    const plain = c("plain", "2026-03-20", 10_000, "other");
    const line = (last4: string | null) => ({ last4, cents: 10_000 });
    assert.deepEqual(ids(matchDeposits(20_000, "2026-03-20", [line(null), line("1111")], [inA, inB])), ["b", "a"]);
    assert.deepEqual(ids(matchDeposits(20_000, "2026-03-20", [line("1111"), line(null)], [inA, inB])), ["a", "b"]);
    // Digits that fit two accounts leave the one that fits only one its own.
    assert.deepEqual(ids(matchDeposits(20_000, "2026-03-20", [line("111"), line("1111")], [inA, c("a2", "2026-03-20", 10_000, "x", { accountDigits: ["9111"] })])), ["a2", "a"]);
    // The unnamed line moves on to the other account: the named one can only be the account without digits.
    assert.deepEqual(ids(matchDeposits(20_000, "2026-03-20", [line(null), line("3333")], [plain, inB])), ["b", "plain"]);
    assert.deepEqual(ids(matchDeposits(30_000, "2026-03-20", [line(null), line(null), line("1111")], [inA, inB])), ["b", null, "a"]);
  });

  test("a deposit linked as a transfer counts only in the account the stub names", () => {
    const split = [{ last4: "4321", cents: 100_000 }];
    assert.deepEqual(ids(matchDeposits(100_000, "2026-03-20", split, [c("t", "2026-03-20", 100_000, "chk", { accountDigits: ["4321"], isTransfer: true })])), ["t"]);
    assert.deepEqual(ids(matchDeposits(100_000, "2026-03-20", split, [c("t", "2026-03-20", 100_000, "chk", { isTransfer: true })])), [null]);
    assert.deepEqual(matchDeposits(100_000, "2026-03-20", null, [c("t", "2026-03-20", 100_000, "chk", { isTransfer: true })]), []);
  });
});

describe("a pay date before the bank history here", () => {
  const banks = [
    { digits: ["321"], first: "2026-09-02" as ISODate },
    { digits: ["8765"], first: "2026-08-10" as ISODate },
  ];
  test("the account the stub names, else every bank account, starts later", () => {
    assert.equal(beforeHistory("2026-08-28", "4321", banks), true);
    assert.equal(beforeHistory("2026-08-28", "8765", banks), false);
    assert.equal(beforeHistory("2026-08-28", null, banks), false);
    assert.equal(beforeHistory("2026-07-31", null, banks), true);
    assert.equal(beforeHistory("2026-07-31", "9999", banks), true);
    assert.equal(beforeHistory("2026-07-31", null, []), false);
  });
});

describe("the same stub twice", () => {
  test("same pay date and net pay, whatever the employer is called; a different gross is another stub", () => {
    assert.equal(samePaystub({ payDate: "2026-12-04", net: 234_400, gross: 340_500 }, { payDate: "2026-12-04", net: 234_400, gross: null }), true);
    assert.equal(samePaystub({ payDate: "2026-12-04", net: 234_400, gross: 340_500 }, { payDate: "2026-12-04", net: 234_400, gross: 340_000 }), false);
    assert.equal(samePaystub({ payDate: "2026-12-04", net: 234_400, gross: null }, { payDate: "2026-11-20", net: 234_400, gross: null }), false);
    assert.equal(samePaystub({ payDate: "2026-12-04", net: null, gross: 1 }, { payDate: "2026-12-04", net: null, gross: 1 }), false);
  });

  test("the same stub read with another pay date or net pay: the same period, gross and year to date", () => {
    const a = { periodStart: "2026-03-01", periodEnd: "2026-03-14", gross: 320_000, grossYtd: 1_920_000, untaxed: null };
    assert.equal(sameStubReadAgain(a, { ...a }), true);
    assert.equal(sameStubReadAgain(a, { ...a, periodEnd: "2026-03-28" }), false);
    assert.equal(sameStubReadAgain(a, { ...a, grossYtd: 2_240_000 }), false);
    assert.equal(sameStubReadAgain({ ...a, grossYtd: null }, { ...a, grossYtd: null }), false);
    assert.equal(sameStubReadAgain({ ...a, periodStart: null }, { ...a, periodStart: null }), false);
    // Two checks for reimbursements alone on one day are told apart by the reimbursement.
    const zero = { ...a, gross: 0, untaxed: 5_000 };
    assert.equal(sameStubReadAgain(zero, { ...zero, untaxed: 9_900 }), false);
    assert.equal(sameStubReadAgain(zero, { ...zero, untaxed: null }), true);
  });

  test("a name already used for the same employer is kept", () => {
    assert.equal(knownEmployerName("BLUE HERON WIDGETS", ["Blue Heron"]), "Blue Heron");
    assert.equal(knownEmployerName("Heron", ["Blue Heron Widgets"]), "Blue Heron Widgets");
    assert.equal(knownEmployerName("Acme Widgets, Inc.", ["ACME WIDGETS"]), "ACME WIDGETS");
    assert.equal(knownEmployerName("Bright Path LLC", ["Blue Heron"]), "Bright Path LLC");
    assert.equal(knownEmployerName("Blue Heron Widgets", ["Blue Heron Widgets", "Blue Heron Bakery"]), "Blue Heron Widgets");
    assert.equal(knownEmployerName("Blue Heron", ["Blue Heron Widgets", "Blue Heron Bakery"]), "Blue Heron");
  });
});

describe("the 401(k) and the year's limit", () => {
  test("maxed: the year to date reached the limit and nothing more comes out", () => {
    const s = retirementStatus([
      stub("2026-11-06", { gross: 300_000, retirement: 100_000 }, { retirement: 2_400_000 }),
      stub("2026-11-20", { gross: 300_000, retirement: 50_000 }, { retirement: 2_450_000 }),
      stub("2026-12-04", { gross: 300_000 }, { retirement: 2_450_000 }),
    ]);
    assert.deepEqual(s, { year: 2026, deferredCents: 2_450_000, elsewhereCents: 0, limitCents: 2_450_000, maxed: true, reachedOn: "2026-11-20", stopped: true });
  });

  test("the limit is the person's: other jobs of the year and their catch-up count", () => {
    const second = [stub("2026-12-04", { gross: 300_000, retirement: 100_000 }, { retirement: 461_536 })];
    const s = retirementStatus(second, { limitCents: 2_450_000, elsewhereCents: 1_500_005 });
    assert.deepEqual([s?.deferredCents, s?.elsewhereCents, s?.maxed], [461_536, 1_500_005, false]);
    assert.equal(retirementStatus(second, { limitCents: 2_450_000, elsewhereCents: 1_988_464 })?.maxed, true);
    assert.equal(retirementStatus([stub("2026-12-04", { retirement: 130_000 }, { retirement: 2_730_000 })], { limitCents: 3_250_000, elsewhereCents: 0 })?.maxed, false);
  });

  test("on the way, Roth counted with pre-tax; a year with no known limit claims nothing", () => {
    const s = retirementStatus([stub("2026-06-05", { retirement: 50_000, roth: 25_000 }, { retirement: 600_000, roth: 300_000 })]);
    assert.equal(s?.deferredCents, 900_000);
    assert.equal(s?.maxed, false);
    assert.equal(s?.stopped, false);
    assert.equal(retirementStatus([stub("2031-06-06", { retirement: 50_000 }, { retirement: 3_000_000 })])?.limitCents, null);
    assert.equal(retirementStatus([stub("2026-06-05", { gross: 1 })]), null);
  });
});

describe("the W-2 with every line of the stub", () => {
  test("section 125 insurance, the employer's HSA and untaxed pay come off; Social Security wages stop at the wage base", () => {
    const w2 = expectedW2([
      stub("2026-12-18", { gross: 900_000 }, {
        gross: 20_000_000,
        retirement: 2_450_000,
        hsa: 360_000,
        medical: 240_000,
        dental: 36_000,
        vision: 24_000,
        employerHsa: 100_000,
        untaxed: 80_000,
        imputed: 12_000,
      }),
    ]);
    assert.ok(w2);
    const fica = 20_000_000 - 80_000 - 100_000 - 360_000 - 300_000;
    assert.equal(w2.wages, fica - 2_450_000);
    assert.equal(w2.medicareWages, fica);
    assert.equal(w2.socialSecurityWages, 18_450_000);
    assert.equal(w2.ssWageBase, 18_450_000);
    assert.deepEqual([w2.hsa, w2.employerHsa, w2.imputed], [360_000, 100_000, 12_000]);
  });

  test("reimbursements paid on top of gross pay come off nothing", () => {
    // 10,000.00 gross + 200.00 reimbursed: 1,000.00 federal and 139.20 Medicare off, 9,060.80 paid.
    const figures = { gross: 1_000_000, net: 906_080, untaxed: 20_000, federal: 100_000, medicare: 13_920 };
    const onTop = expectedW2([stub("2026-03-06", figures, figures)]);
    assert.equal(onTop?.wages, 1_000_000);
    assert.equal(onTop?.medicareWages, 1_000_000);
    // The same counted in gross pay: 8,860.80 paid.
    const inside = { ...figures, net: 886_080 };
    assert.equal(expectedW2([stub("2026-03-06", inside, inside)])?.wages, 980_000);
  });

  test("pay excluded from taxable wages stays in boxes 3 and 5 when the Medicare withheld was taken on it", () => {
    // 10,000.00 gross with 200.00 of reimbursements; 200.00 HSA. FICA on 9,800.00 = 142.10 Medicare.
    const taxed = expectedW2([stub("2026-03-06", { gross: 1_000_000 }, { gross: 1_000_000, hsa: 20_000, untaxed: 20_000, medicare: 14_210 })]);
    assert.ok(taxed);
    assert.equal(taxed.wages, 960_000);
    assert.deepEqual([taxed.socialSecurityWages, taxed.medicareWages], [980_000, 980_000]);
    // The same stub with Medicare on 9,600.00 (139.20): the reimbursements were left out of FICA too.
    const untaxed = expectedW2([stub("2026-03-06", { gross: 1_000_000 }, { gross: 1_000_000, hsa: 20_000, untaxed: 20_000, medicare: 13_920 })]);
    assert.ok(untaxed);
    assert.equal(untaxed.wages, 960_000);
    assert.deepEqual([untaxed.socialSecurityWages, untaxed.medicareWages], [960_000, 960_000]);
    // Past $200,000 the additional 0.9% counts: 210,000.00 of wages = 3,045.00 + 90.00.
    const high = expectedW2([stub("2026-12-18", { gross: 1 }, { gross: 21_050_000, untaxed: 50_000, medicare: 313_500 })]);
    assert.ok(high);
    assert.equal(high.medicareWages, 21_000_000);
  });
});
