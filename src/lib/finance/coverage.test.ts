import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  balanceChecks,
  balanceIsData,
  computeCoverage,
  feedHealth,
  freshnessOf,
  monthRange,
  negativeRuns,
  statementDays,
  type CoverageInput,
} from "@/lib/finance/coverage";

const base = (over: Partial<CoverageInput>): CoverageInput => ({
  accountClass: "checking",
  today: "2026-05-10",
  months: monthRange("2025-12", "2026-05"),
  monthCounts: [],
  firstTxDate: null,
  lastTxDate: null,
  firstBalanceDate: null,
  fed: false,
  balanceSources: [],
  daily: [],
  exactAnchors: [],
  negativeDerived: [],
  ...over,
});

const st = (date: string, cents: number) => ({ date, cents, source: "statement" });

describe("statement chain with March missing", () => {
  // Jan, Feb and Apr statements of a checking account; March moved +$20.00 but was never imported.
  const input = base({
    monthCounts: [
      { month: "2026-01", origin: "statement", count: 2 },
      { month: "2026-02", origin: "statement", count: 2 },
      { month: "2026-04", origin: "statement", count: 1 },
    ],
    firstTxDate: "2026-01-05",
    lastTxDate: "2026-04-10",
    firstBalanceDate: "2025-12-31",
    balanceSources: [
      { month: "2025-12", source: "statement" },
      { month: "2026-01", source: "statement" },
      { month: "2026-02", source: "statement" },
      { month: "2026-03", source: "statement" },
      { month: "2026-04", source: "statement" },
      // The nightly cron copies the balance of an account no feed updates: not data.
      { month: "2026-05", source: "cron" },
    ],
    daily: [
      { date: "2026-01-05", cents: 50000 },
      { date: "2026-01-20", cents: -30000 },
      { date: "2026-02-03", cents: -10000 },
      { date: "2026-02-25", cents: 5000 },
      { date: "2026-04-10", cents: -7000 },
    ],
    exactAnchors: [st("2026-04-30", 110000), st("2025-12-31", 100000), st("2026-01-31", 120000), st("2026-02-28", 115000), st("2026-03-31", 117000)],
  });
  const res = computeCoverage(input);

  test("checks: three pass, the one across March fails by its net movement", () => {
    assert.deepEqual(res.checks, { passed: 3, failed: 1 });
    assert.equal(res.issues.length, 1);
    const issue = res.issues[0];
    assert.equal(issue.kind, "break");
    if (issue.kind !== "break") return;
    assert.equal(issue.check.from.date, "2026-02-28");
    assert.equal(issue.check.to.date, "2026-03-31");
    assert.equal(issue.check.movedCents, 0);
    assert.equal(issue.check.differenceCents, 2000);
    assert.deepEqual(issue.quietMonths, ["2026-03"], "the empty month is named in the break, not as a separate gap");
  });

  test("cells", () => {
    const by = Object.fromEntries(res.cells.map((c) => [c.month, c]));
    assert.equal(by["2025-12"].kind, "before", "the opening balance alone doesn't start the history");
    assert.equal(by["2026-01"].kind, "statement");
    assert.deepEqual([by["2026-01"].checkableDays, by["2026-01"].verifiedDays], [27, 27], "from the first transaction");
    assert.deepEqual([by["2026-02"].checkableDays, by["2026-02"].verifiedDays], [28, 28]);
    assert.equal(by["2026-03"].kind, "empty", "a statement's opening balance on the 31st says nothing about March");
    assert.equal(by["2026-03"].issue, "break");
    assert.equal(by["2026-03"].verifiedDays, 0);
    assert.equal(by["2026-04"].verifiedDays, 30);
    assert.equal(by["2026-04"].issue, null);
    assert.equal(by["2026-05"].kind, "empty", "a cron copy of a manual balance isn't data");
    assert.deepEqual([by["2026-05"].checkableDays, by["2026-05"].verifiedDays], [10, 0], "up to today");
  });
});

describe("quiet months", () => {
  const csv = (month: string) => ({ month, origin: "csv" as const, count: 4 });

  test("consecutive quiet months of an imported account are one gap", () => {
    const res = computeCoverage(
      base({
        today: "2026-06-15",
        months: monthRange("2026-01", "2026-06"),
        monthCounts: [csv("2026-01"), csv("2026-02"), csv("2026-05")],
        firstTxDate: "2026-01-02",
        lastTxDate: "2026-05-20",
      }),
    );
    assert.deepEqual(res.issues, [{ kind: "gap", fromMonth: "2026-03", toMonth: "2026-04" }]);
    assert.deepEqual(
      res.cells.map((c) => c.issue),
      [null, null, "gap", "gap", null, null],
      "June has no transactions yet but comes after the last one: staleness, not a gap",
    );
  });

  test("a feed's balances in a month mean it really was quiet", () => {
    const res = computeCoverage(
      base({
        accountClass: "savings",
        fed: true,
        months: monthRange("2026-01", "2026-04"),
        monthCounts: [
          { month: "2026-01", origin: "synced", count: 1 },
          { month: "2026-03", origin: "synced", count: 1 },
        ],
        firstTxDate: "2026-01-31",
        lastTxDate: "2026-03-31",
        balanceSources: monthRange("2026-01", "2026-04").map((month) => ({ month, source: "cron" })),
      }),
    );
    assert.deepEqual(res.issues, []);
    assert.deepEqual(
      res.cells.map((c) => c.kind),
      ["synced", "balances", "synced", "balances"],
    );
  });

  test("a passing check across a quiet month proves it quiet", () => {
    const res = computeCoverage(
      base({
        today: "2026-04-02",
        months: monthRange("2026-01", "2026-04"),
        monthCounts: [csv("2026-01"), csv("2026-03")],
        firstTxDate: "2026-01-10",
        lastTxDate: "2026-03-15",
        daily: [
          { date: "2026-01-10", cents: 1000 },
          { date: "2026-03-15", cents: -400 },
        ],
        exactAnchors: [
          { date: "2026-01-31", cents: 6000, source: "import" },
          { date: "2026-03-31", cents: 5600, source: "import" },
        ],
      }),
    );
    assert.deepEqual(res.issues, []);
    assert.deepEqual(res.checks, { passed: 1, failed: 0 });
    const feb = res.cells.find((c) => c.month === "2026-02")!;
    assert.equal(feb.kind, "empty");
    assert.equal(feb.verifiedDays, 28);
    assert.equal(feb.issue, null);
  });

  test("investments and loans: no checks, no gaps", () => {
    const res = computeCoverage(
      base({
        accountClass: "investment",
        months: monthRange("2026-01", "2026-03"),
        monthCounts: [
          { month: "2026-01", origin: "synced", count: 3 },
          { month: "2026-03", origin: "synced", count: 3 },
        ],
        firstTxDate: "2026-01-02",
        lastTxDate: "2026-03-02",
        exactAnchors: [
          { date: "2026-01-31", cents: 1, source: "import" },
          { date: "2026-02-28", cents: 999, source: "import" },
        ],
        balanceSources: [{ month: "2026-02", source: "import" }],
      }),
    );
    assert.deepEqual(res.issues, []);
    assert.deepEqual(res.checks, { passed: 0, failed: 0 });
    assert.equal(res.cells[1].kind, "balances", "imported balances count as data for an investment account");
  });
});

describe("negative derived balances", () => {
  const rows = [
    { date: "2026-01-04", cents: -5000 },
    { date: "2026-01-03", cents: -10000 },
    { date: "2026-01-06", cents: -2000 },
    { date: "2026-01-31", cents: -100 },
    { date: "2026-02-01", cents: -300 },
  ];

  test("runs of consecutive days with their lowest point", () => {
    assert.deepEqual(negativeRuns(rows), [
      { from: "2026-01-03", to: "2026-01-04", lowestCents: -10000, lowestDate: "2026-01-03" },
      { from: "2026-01-06", to: "2026-01-06", lowestCents: -2000, lowestDate: "2026-01-06" },
      { from: "2026-01-31", to: "2026-02-01", lowestCents: -300, lowestDate: "2026-02-01" },
    ]);
  });

  test("flagged on checking, not on a card", () => {
    const over = { months: monthRange("2026-01", "2026-02"), firstTxDate: "2026-01-02", lastTxDate: "2026-02-20", negativeDerived: rows };
    const checking = computeCoverage(base(over));
    assert.equal(checking.issues.filter((i) => i.kind === "negative").length, 3);
    assert.deepEqual(
      checking.cells.map((c) => c.issue),
      ["negative", "negative"],
    );
    assert.deepEqual(computeCoverage(base({ ...over, accountClass: "credit_card" })).issues, []);
  });
});

describe("balance checks", () => {
  test("transactions on the first balance's day belong before it; on the second's, inside", () => {
    const checks = balanceChecks(
      [
        { date: "2026-01-01", cents: 1000, source: "import" },
        { date: "2026-01-03", cents: 1500, source: "import" },
      ],
      [
        { date: "2026-01-01", cents: 999999 },
        { date: "2026-01-02", cents: 200 },
        { date: "2026-01-03", cents: 300 },
        { date: "2026-01-04", cents: 999999 },
      ],
    );
    assert.deepEqual(
      checks.map((c) => [c.movedCents, c.differenceCents]),
      [[500, 0]],
    );
  });

  test("a doubled row shows as a negative difference", () => {
    const [c] = balanceChecks(
      [
        { date: "2026-01-31", cents: 10000, source: "statement" },
        { date: "2026-02-28", cents: 9000, source: "statement" },
      ],
      [
        { date: "2026-02-10", cents: -1000 },
        { date: "2026-02-10", cents: -1000 },
      ],
    );
    assert.equal(c.differenceCents, 1000, "9000 − (10000 − 2000)");
  });

  test("which balances count as data", () => {
    assert.equal(balanceIsData("statement", true, false), false);
    assert.equal(balanceIsData("cron", true, false), false);
    assert.equal(balanceIsData("cron", true, true), true);
    assert.equal(balanceIsData("manual", true, false), true);
    assert.equal(balanceIsData("import", false, false), true);
  });
});

describe("statement rows count on the statement's closing date", () => {
  // Two card statements closing Jan 20 and Feb 20 (balances as stored: what's owed is negative).
  // A $10.00 coffee bought Jan 19 posted Jan 21, so it's printed on the February statement.
  const anchors = [st("2025-12-20", -50000), st("2026-01-20", -60000), st("2026-02-20", -65000)];
  const rows = [
    { date: "2026-01-05", cents: -9000, statement: "jan" },
    { date: "2026-01-19", cents: -1000, statement: "jan" },
    { date: "2026-01-19", cents: -1000, statement: "feb" },
    { date: "2026-02-10", cents: -4000, statement: "feb" },
  ];

  test("by date the boundary row lands in the wrong check, and both fail", () => {
    const byDate = balanceChecks(anchors, statementDays(rows.map((r) => ({ ...r, statement: null })), new Map(), anchors));
    assert.deepEqual(
      byDate.map((c) => c.differenceCents),
      [1000, -1000],
    );
  });

  test("by statement both add up: closing found from the balances", () => {
    const days = statementDays(rows, new Map(), anchors);
    assert.deepEqual(days, [
      { date: "2026-01-20", cents: -10000 },
      { date: "2026-02-20", cents: -5000 },
    ]);
    assert.deepEqual(
      balanceChecks(anchors, days).map((c) => c.differenceCents),
      [0, 0],
    );
  });

  test("a stored closing date wins; rows of anything else keep their dates", () => {
    const days = statementDays(
      [
        { date: "2026-01-19", cents: -1000, statement: "feb" },
        { date: "2026-01-19", cents: -700, statement: null },
      ],
      new Map([["feb", "2026-02-20"]]),
      [],
    );
    assert.deepEqual(days, [
      { date: "2026-01-19", cents: -700 },
      { date: "2026-02-20", cents: -1000 },
    ]);
  });

  test("a statement with no balance on or after its rows keeps their dates", () => {
    assert.deepEqual(statementDays([{ date: "2026-03-05", cents: -300, statement: "mar" }], new Map(), anchors), [{ date: "2026-03-05", cents: -300 }]);
  });
});

describe("freshness", () => {
  const now = new Date("2026-05-10T12:00:00Z");
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
  const f = (over: Partial<Parameters<typeof freshnessOf>[0]>) =>
    freshnessOf({ accountClass: "checking", feeds: [], imported: false, dataThrough: null, today: "2026-05-10", now, ...over });

  test("feed health", () => {
    assert.equal(feedHealth({ status: "active", lastSuccessAt: hoursAgo(2) }, now), "ok");
    assert.equal(feedHealth({ status: "error", lastSuccessAt: hoursAgo(5) }, now), "failing", "one failed sync after a recent success");
    assert.equal(feedHealth({ status: "error", lastSuccessAt: hoursAgo(80) }, now), "stale");
    assert.equal(feedHealth({ status: "active", lastSuccessAt: hoursAgo(80) }, now), "stale", "silent for over three days");
    assert.equal(feedHealth({ status: "active", lastSuccessAt: null }, now), "stale", "never synced");
    assert.equal(feedHealth({ status: "reauth_required", lastSuccessAt: hoursAgo(1) }, now), "reauth", "needs the person at once");
    assert.equal(feedHealth({ status: "disabled", lastSuccessAt: hoursAgo(900) }, now), "paused");
  });

  test("feeds", () => {
    assert.equal(f({ feeds: [{ status: "error", lastSuccessAt: hoursAgo(5) }] }).stale, false, "a blip isn't stale");
    assert.equal(f({ feeds: [{ status: "active", lastSuccessAt: hoursAgo(80) }] }).stale, true);
    assert.equal(f({ feeds: [{ status: "disabled", lastSuccessAt: hoursAgo(900) }] }).stale, false, "paused on purpose");
    const two = f({
      feeds: [
        { status: "active", lastSuccessAt: hoursAgo(1) },
        { status: "reauth_required", lastSuccessAt: hoursAgo(200) },
      ],
    });
    assert.deepEqual(two, { kind: "feed", health: "ok", lastSuccessAt: hoursAgo(1).toISOString(), stale: false }, "data still arrives through the healthy feed");
  });

  test("imported and manual accounts", () => {
    assert.deepEqual(f({ imported: true, dataThrough: "2026-04-30" }), { kind: "imported", dataThrough: "2026-04-30", stale: false });
    assert.equal(f({ imported: true, dataThrough: "2026-03-31" }).stale, true, "a newer statement is probably out");
    assert.equal(f({ dataThrough: "2025-01-01" }).kind, "manual", "a cash wallet kept by hand");
    assert.equal(f({ accountClass: "real_estate", imported: true, dataThrough: "2025-01-01" }).kind, "manual");
  });
});
