import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, type ISODate } from "@/lib/dates";
import { emptyFigures, type PaystubDepositLine, type PaystubField } from "@/lib/import/paystub";
import { sumCents } from "@/lib/money";
import { businessDay } from "./business-days";
import { paydaysAhead, payForecast, paySchedule, planPaychecks, regularPay, type PaidStub, type SavedStub } from "./paychecks";
import type { HistoryTx } from "./recurring";

// Synthetic pay: made-up employers, amounts and accounts.

const d = (s: string) => s as ISODate;
let n = 0;

interface Check {
  gross: number;
  net: number;
  /** 401(k) this check and year to date. */
  k?: number;
  kYtd?: number;
  federal?: number;
  ss?: number;
  ssYtd?: number;
  untaxed?: number;
}

function figures(c: Check) {
  const f = emptyFigures();
  const set = (k: PaystubField, current?: number, ytd?: number) => {
    if (current !== undefined) f[k].current = current;
    if (ytd !== undefined) f[k].ytd = ytd;
  };
  set("gross", c.gross);
  set("net", c.net);
  set("retirement", c.k, c.kYtd);
  set("federal", c.federal);
  set("socialSecurity", c.ss, c.ssYtd);
  set("untaxed", c.untaxed);
  return f;
}

const saved = (payDate: string, c: Check, split: PaystubDepositLine[] = [], employer = "Acme Widgets"): SavedStub => ({
  id: `s${++n}`,
  employer,
  payDate: d(payDate),
  figures: figures(c),
  split,
});

const paid = (payDate: string, c: Check, split: [string, number][] = []): PaidStub => ({
  ...saved(payDate, c),
  lines: split.map(([accountId, cents]) => ({ accountId, last4: null, cents })),
});

const dep = (date: string, accountId: string, amountCents: number, over: Partial<HistoryTx> = {}): HistoryTx => ({
  id: `t${++n}`,
  date: d(date),
  accountId,
  amountCents,
  merchantKey: "acme widgets payroll",
  payee: "Acme Widgets Payroll",
  categoryId: null,
  isTransfer: false,
  ...over,
});

/** `count` payday dates ending at `last`, oldest first. */
const every = (days: number, last: string, count: number) => Array.from({ length: count }, (_, i) => addDays(d(last), -days * (count - 1 - i)));

const brief = (p: ReturnType<typeof planPaychecks>) => p?.checks.map((c) => [c.date, c.netCents]);

describe("paydays", () => {
  test("a payday on a weekend or a bank holiday is the business day before", () => {
    assert.equal(businessDay(d("2026-12-18")), "2026-12-18");
    assert.equal(businessDay(d("2026-11-15")), "2026-11-13"); // a Sunday
    assert.equal(businessDay(d("2027-01-01")), "2026-12-31"); // New Year's Day
    assert.equal(businessDay(d("2026-07-03")), "2026-07-03"); // July 4 is a Saturday: banks are open the day before
    assert.equal(businessDay(d("2027-07-05")), "2027-07-02"); // July 4 is a Sunday, kept on the Monday
    assert.equal(businessDay(d("2026-11-26")), "2026-11-25"); // Thanksgiving
    assert.equal(businessDay(d("2027-12-31")), "2027-12-31"); // 2028's New Year's Day is a Saturday
  });

  test("every two weeks, whatever a holiday did to one date", () => {
    const s = paySchedule([d("2026-05-22"), d("2026-06-05"), d("2026-06-18"), d("2026-07-02"), d("2026-07-17"), d("2026-07-31"), d("2026-08-14")]);
    assert.equal(s?.frequency, "biweekly");
    assert.equal(s?.anchor, "2026-08-14");
  });

  test("weekly, twice a month, and monthly", () => {
    assert.equal(paySchedule(every(7, "2026-08-14", 6))?.frequency, "weekly");
    // The 15th and the month's end, moved off weekends.
    assert.deepEqual(paySchedule([d("2026-07-15"), d("2026-07-31"), d("2026-08-14"), d("2026-08-31"), d("2026-09-15"), d("2026-09-30")]), {
      frequency: "semimonthly",
      anchor: "2026-09-15",
      monthEnd: true,
    });
    assert.deepEqual(paySchedule([d("2026-07-31"), d("2026-08-31"), d("2026-09-30"), d("2026-10-30")]), { frequency: "monthly", anchor: "2026-01-31" });
  });

  test("the 1st and the 15th are planned for the 1st and the 15th", () => {
    const checks = ["2026-02-27", "2026-03-13", "2026-04-01", "2026-04-15", "2026-05-01", "2026-05-15", "2026-06-01"].map(d);
    assert.deepEqual(paySchedule(checks), { frequency: "semimonthly", anchor: "2026-06-01", monthEnd: false });
    // Paid on Friday for Sunday the 1st: that payday isn't still to come.
    const early = checks.concat(["2026-06-15", "2026-07-01", "2026-07-15", "2026-07-31"].map(d));
    const stubs = early.map((p) => paid(p, { gross: 300_000, net: 210_000 }));
    const pay = regularPay(stubs, { today: d("2026-08-01") })!;
    assert.deepEqual(paydaysAhead(pay, d("2026-09-20")).map((p) => p.date), ["2026-08-14", "2026-09-01", "2026-09-15"]);
  });

  test("a Monday payday a holiday moved to the Friday before isn't planned again", () => {
    const stubs = ["2026-04-27", "2026-05-04", "2026-05-11", "2026-05-18", "2026-05-22"].map((p) => paid(p, { gross: 100_000, net: 75_000 }));
    const pay = regularPay(stubs, { today: d("2026-05-23") })!;
    assert.deepEqual(paydaysAhead(pay, d("2026-06-10")).map((p) => p.date), ["2026-06-01", "2026-06-08"]);
  });

  test("irregular or too few dates have no schedule", () => {
    assert.equal(paySchedule([d("2026-08-14"), d("2026-08-28")]), null);
    assert.equal(paySchedule([d("2026-03-02"), d("2026-03-06"), d("2026-04-29"), d("2026-05-01"), d("2026-08-28")]), null);
  });
});

describe("planning checks", () => {
  const steady = every(14, "2026-08-28", 6).map((p) => paid(p, { gross: 300_000, net: 210_000 }));

  test("the next ones, at the usual net pay", () => {
    assert.deepEqual(brief(planPaychecks(steady, { today: d("2026-09-01"), end: d("2026-10-01") })), [
      ["2026-09-11", 210_000],
      ["2026-09-25", 210_000],
    ]);
  });

  test("none when the stubs are old, or the pay stopped", () => {
    assert.equal(planPaychecks(steady, { today: d("2026-11-15"), end: d("2026-12-15") }), null);
    // Deposits still coming keep it going; stubs too old don't.
    assert.ok(planPaychecks(steady, { today: d("2026-11-15"), end: d("2026-12-15"), lastSeen: d("2026-11-06") }));
    assert.equal(planPaychecks(steady, { today: d("2027-02-01"), end: d("2027-03-01"), lastSeen: d("2027-01-29") }), null);
    assert.equal(planPaychecks(steady.slice(-2), { today: d("2026-09-01"), end: d("2026-10-01") }), null);
  });

  test("the last day of the month stays the last day", () => {
    const dates = ["2026-07-15", "2026-07-31", "2026-08-14", "2026-08-31", "2026-09-15", "2026-09-30"];
    const stubs = dates.map((p) => paid(p, { gross: 300_000, net: 210_000 }));
    assert.deepEqual(planPaychecks(stubs, { today: d("2026-10-01"), end: d("2026-11-30") })?.checks.map((c) => c.date), [
      "2026-10-15",
      "2026-10-30", // the 31st is a Saturday
      "2026-11-13", // the 15th is a Sunday
      "2026-11-30",
    ]);
  });

  test("a bonus or overtime check isn't repeated, nor a reimbursement", () => {
    const bonus = [...steady.slice(0, -1), paid("2026-08-28", { gross: 900_000, net: 600_000 })];
    assert.deepEqual(brief(planPaychecks(bonus, { today: d("2026-09-01"), end: d("2026-09-20") })), [["2026-09-11", 210_000]]);
    const reimbursed = [...steady.slice(0, -1), paid("2026-08-28", { gross: 300_000, net: 215_000, untaxed: 5_000 })];
    assert.deepEqual(brief(planPaychecks(reimbursed, { today: d("2026-09-01"), end: d("2026-09-20") })), [["2026-09-11", 210_000]]);
    const apart = [...steady, paid("2026-09-04", { gross: 0, net: 4_000, untaxed: 4_000 })];
    assert.deepEqual(brief(planPaychecks(apart, { today: d("2026-09-05"), end: d("2026-09-20") })), [["2026-09-11", 210_000]]);
  });

  test("a raise counts once two checks agree on it", () => {
    const one = [...steady.slice(0, -1), paid("2026-08-28", { gross: 320_000, net: 222_000 })];
    assert.deepEqual(brief(planPaychecks(one, { today: d("2026-09-01"), end: d("2026-09-20") })), [["2026-09-11", 210_000]]);
    const two = [...steady.slice(0, -2), paid("2026-08-14", { gross: 320_000, net: 222_000 }), paid("2026-08-28", { gross: 320_000, net: 222_000 })];
    assert.deepEqual(brief(planPaychecks(two, { today: d("2026-09-01"), end: d("2026-09-20") })), [["2026-09-11", 222_000]]);
  });

  test("after the 401(k) reached the year's limit, the new year's first check drops back", () => {
    // $1,000 a check until the 2026 limit ($24,500), seen in full on the August stubs.
    const stubs = [
      ...every(14, "2026-11-06", 4).map((p, i) => paid(p, { gross: 400_000, net: 220_000, k: 100_000, kYtd: 2_150_000 + i * 100_000 })),
      paid("2026-11-20", { gross: 400_000, net: 290_000, k: 0, kYtd: 2_450_000 }),
      paid("2026-12-04", { gross: 400_000, net: 290_000, k: 0, kYtd: 2_450_000 }),
    ];
    const plan = planPaychecks(stubs, { today: d("2026-12-11"), end: d("2027-02-01") });
    assert.deepEqual(brief(plan), [
      ["2026-12-18", 290_000],
      ["2026-12-31", 290_000], // January 1's check, paid the day before
      ["2027-01-15", 220_000],
      ["2027-01-29", 220_000],
    ]);
    assert.deepEqual(
      plan?.checks.map((c) => [c.like, c.change]),
      [
        ["2026-12-04", null],
        ["2026-12-04", null],
        ["2026-11-06", { cents: -70_000, why: "deferral_starts" }],
        ["2026-11-06", null],
      ],
    );
  });

  test("the 401(k) about to reach the limit: a partial check, then a full one, less the tax on it", () => {
    // $1,000 a check, $1,400 to go; tax 20% of taxable pay ($3,000).
    const stubs = every(14, "2026-10-09", 4).map((p, i) => paid(p, { gross: 400_000, net: 240_000, k: 100_000, kYtd: 2_010_000 + i * 100_000, federal: 60_000 }));
    const plan = planPaychecks(stubs, { today: d("2026-10-12"), end: d("2026-11-30") });
    assert.deepEqual(
      plan?.checks.map((c) => [c.date, c.netCents, c.change?.why ?? null]),
      [
        ["2026-10-23", 240_000, null],
        ["2026-11-06", 288_000, "deferral_limit"], // $400 in: $600 more, less 20%
        ["2026-11-20", 320_000, "deferral_limit"],
      ],
    );
  });

  test("no 401(k), or one short of the limit, changes nothing in January", () => {
    const stubs = every(14, "2026-12-04", 4).map((p, i) => paid(p, { gross: 300_000, net: 200_000, k: 15_000, kYtd: 300_000 + i * 15_000 }));
    assert.deepEqual(new Set(planPaychecks(stubs, { today: d("2026-12-11"), end: d("2027-02-01") })?.checks.map((c) => c.netCents)), new Set([200_000]));
  });

  test("Social Security stops at the wage base and starts again", () => {
    // 2026's most: 6.2% of $184,500 = $11,439. Seen in full in the fall.
    const stubs = [
      ...every(14, "2026-11-06", 4).map((p, i) => paid(p, { gross: 900_000, net: 600_000, ss: 55_800, ssYtd: 976_500 + i * 55_800 })),
      paid("2026-11-20", { gross: 900_000, net: 655_800, ss: 0, ssYtd: 1_143_900 }),
      paid("2026-12-04", { gross: 900_000, net: 655_800, ss: 0, ssYtd: 1_143_900 }),
    ];
    assert.deepEqual(
      planPaychecks(stubs, { today: d("2026-12-11"), end: d("2027-01-20") })?.checks.map((c) => [c.date, c.netCents, c.change?.why ?? null]),
      [
        ["2026-12-18", 655_800, null],
        ["2026-12-31", 655_800, null],
        ["2027-01-15", 600_000, "ss_starts"],
      ],
    );
  });

  test("a part that stays the same is a fixed amount; the rest takes what's left", () => {
    const stubs = [
      paid("2026-07-31", { gross: 400_000, net: 220_000 }, [["bank", 100_000], ["spend", 120_000]]),
      paid("2026-08-14", { gross: 400_000, net: 230_000 }, [["bank", 100_000], ["spend", 130_000]]),
      paid("2026-08-28", { gross: 400_000, net: 230_000 }, [["bank", 100_000], ["spend", 130_000]]),
    ];
    const plan = planPaychecks(stubs, { today: d("2026-09-01"), end: d("2026-09-20") })!;
    assert.deepEqual(plan.checks[0].parts.map((p) => [p.accountId, p.cents]), [["bank", 100_000], ["spend", 130_000]]);
    assert.deepEqual(plan.divide(200_001).map((p) => p.cents), [100_000, 100_001]);
    // Less than the fixed part: shared, never a negative part, never a lost cent.
    const small = plan.divide(50_001).map((p) => p.cents);
    assert.equal(sumCents(small), 50_001);
    assert.ok(small.every((c) => c >= 0));
  });
});

describe("a new year after the Social Security wage base", () => {
  test("January's checks take the full tax again, whatever the check that reached it took", () => {
    // $9,000.00 every two weeks: 6.2% is $558.00, $6,511.50 kept; the base is reached with half of it still to take.
    const cap = Math.round((18_450_000 * 62) / 1000);
    let ytd = cap - 5 * 55_800 - 27_900;
    const days = Array.from({ length: 9 }, (_, i) => addDays(d("2026-08-28"), i * 14));
    const stubs = days.map((p) => {
      const ss = Math.min(55_800, cap - ytd);
      ytd += ss;
      return paid(p, { gross: 900_000, net: 651_150 + 55_800 - ss, ss, ssYtd: ytd }, [["chk", 651_150 + 55_800 - ss]]);
    });
    const plan = planPaychecks(stubs, { today: d("2026-12-19"), end: d("2027-02-20") })!;
    // The payday of January 1 comes on December 31, still without the tax.
    assert.deepEqual(plan.checks.map((c) => [c.date, c.netCents]), [["2026-12-31", 706_950], ["2027-01-15", 651_150], ["2027-01-29", 651_150], ["2027-02-12", 651_150]]);
  });
});

describe("pay in the forecast", () => {
  const accounts = [
    { id: "bank", digits: ["1111"], forecast: true },
    { id: "spend", digits: ["2222"], forecast: true },
    { id: "ira", digits: ["3333"], forecast: false },
  ];
  const split = (a: number, b: number): PaystubDepositLine[] => [{ last4: "1111", cents: a }, { last4: "2222", cents: b }];
  const dates = every(14, "2026-08-28", 5);
  const stubs = dates.map((p, i) => saved(p, { gross: 400_000, net: 220_000 + i }, split(100_000, 120_000 + i)));
  const history = dates.flatMap((p, i) => [dep(p, "bank", 100_000), dep(addDays(p, -1), "spend", 120_000 + i)]);
  const base = { stubs, history, accounts, today: d("2026-09-01"), end: d("2026-09-30") };

  test("each part lands in its account, and past pay is left out of everything else", () => {
    const side = dep("2026-08-20", "spend", 4_500, { merchantKey: "venmo" });
    const reimbursed = dep("2026-08-18", "spend", 3_000);
    const bonus = dep("2026-07-10", "spend", 300_000);
    const r = payForecast({ ...base, history: [...history, side, reimbursed, bonus] });
    assert.deepEqual(
      r.items.map((i) => [i.date, i.accountId, i.amountCents, i.source, i.kind]),
      [
        ["2026-09-11", "bank", 100_000, "paystub", "income"],
        ["2026-09-11", "spend", 120_004, "paystub", "income"],
        ["2026-09-25", "bank", 100_000, "paystub", "income"],
        ["2026-09-25", "spend", 120_004, "paystub", "income"],
      ],
    );
    assert.deepEqual(r.payIds, new Set([...history.map((t) => t.id), bonus.id]));
    assert.equal(r.isPaySeries({ accountId: "bank", merchantKey: "acme widgets payroll", amountCents: 100_000 }), true);
    assert.equal(r.isPaySeries({ accountId: "bank", merchantKey: "venmo", amountCents: 100_000 }), false);
    assert.equal(r.isPaySeries({ accountId: "ira", merchantKey: "acme widgets payroll", amountCents: 100_000 }), false);
  });

  test("a part that already arrived, a day early, isn't counted again", () => {
    const r = payForecast({ ...base, today: d("2026-09-10"), history: [...history, dep("2026-09-10", "spend", 121_000)] });
    assert.deepEqual(r.items.filter((i) => i.date === "2026-09-11").map((i) => i.accountId), ["bank"]);
    assert.equal(r.ahead[0].netCents, 100_000);
  });

  test("a payday just past with no deposit yet counts today; one long past doesn't", () => {
    const late = payForecast({ ...base, today: d("2026-09-13") });
    assert.deepEqual(late.items.filter((i) => i.late).map((i) => [i.date, i.accountId]), [["2026-09-13", "bank"], ["2026-09-13", "spend"]]);
    const gone = payForecast({ ...base, today: d("2026-09-16") });
    assert.equal(gone.items.some((i) => i.late), false);
  });

  test("a saved stub whose deposit isn't here yet counts at its own amounts", () => {
    const ahead = saved("2026-09-04", { gross: 0, net: 5_000, untaxed: 5_000 }, [{ last4: "2222", cents: 5_000 }]);
    const next = saved("2026-09-11", { gross: 420_000, net: 230_000 }, split(100_000, 130_000));
    const r = payForecast({ ...base, stubs: [...stubs, ahead, next], today: d("2026-09-04") });
    assert.deepEqual(
      r.ahead.map((a) => [a.date, a.netCents, a.basis, a.reimbursement]),
      [
        ["2026-09-04", 5_000, "stub", true],
        ["2026-09-11", 230_000, "stub", false],
        ["2026-09-25", 220_004, "planned", false],
      ],
    );
    assert.equal(r.items[0].label, "Acme Widgets reimbursement");
  });

  test("a stub that doesn't say where it goes follows the earlier ones", () => {
    const next = saved("2026-09-11", { gross: 400_000, net: 225_000 });
    const r = payForecast({ ...base, stubs: [...stubs, next] });
    assert.deepEqual(r.items.filter((i) => i.date === "2026-09-11").map((i) => [i.accountId, i.amountCents]), [["bank", 100_000], ["spend", 125_000]]);
  });

  test("a part going to an account that isn't here is listed but moves nothing", () => {
    const r = payForecast({ ...base, accounts: accounts.filter((a) => a.id !== "spend"), history: history.filter((t) => t.accountId === "bank") });
    assert.deepEqual(new Set(r.items.map((i) => i.accountId)), new Set(["bank"]));
    assert.deepEqual(r.ahead[0].parts.map((p) => [p.accountId, p.last4]), [["bank", "1111"], [null, "2222"]]);
    // Nor does a part going into an investment account.
    const invest = payForecast({ ...base, accounts: [accounts[0], { ...accounts[1], forecast: false }] });
    assert.deepEqual(new Set(invest.items.map((i) => i.accountId)), new Set(["bank"]));
    assert.equal([...invest.payIds].some((id) => history.find((t) => t.id === id)?.accountId === "spend"), false);
  });

  test("no regular pay in the stubs leaves the forecast as it was", () => {
    const r = payForecast({ ...base, stubs: stubs.slice(0, 2) });
    assert.deepEqual([r.items.length, r.ahead.length, r.payIds.size], [0, 0, 0]);
    assert.equal(r.isPaySeries({ accountId: "bank", merchantKey: "acme widgets payroll", amountCents: 100_000 }), false);
  });
});
