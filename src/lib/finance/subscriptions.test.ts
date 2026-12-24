import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addDays, addMonths, type ISODate } from "@/lib/dates";
import {
  auditSubscriptions,
  auditTotals,
  chargesNear,
  pickChargeGroup,
  yearlyCost,
  type AccountContext,
  type SubscriptionInput,
} from "@/lib/finance/subscriptions";

const TODAY = "2026-11-20";

/** Monthly charges on `day` for the months starting at `from`, one amount each. */
const monthly = (from: string, day: number, amounts: number[]) =>
  amounts.map((amountCents, i) => ({ date: `${addMonths(from, i)}-${String(day).padStart(2, "0")}` as ISODate, amountCents }));

const sub = (o: Partial<SubscriptionInput> & Pick<SubscriptionInput, "key" | "charges">): SubscriptionInput => ({
  seriesId: null,
  name: o.key,
  accountId: "card",
  merchantKey: o.key,
  frequency: "monthly",
  trackedCents: null,
  referenceCents: o.charges.at(-1)?.amountCents ?? -1_000,
  active: true,
  pausedOn: null,
  reviewedOn: null,
  ...o,
});

const busy: AccountContext = { otherOutflows: 40, earliest: "2025-09-01" };
const ctx = (entries: Record<string, AccountContext> = {}) => new Map(Object.entries({ card: busy, ...entries }));
const flags = (a: { flags: { kind: string }[] }) => a.flags.map((f) => f.kind).sort();

describe("yearlyCost", () => {
  test("is the price times the charges in a year, exactly", () => {
    assert.equal(yearlyCost("monthly", 1_549), 18_588);
    assert.equal(yearlyCost("weekly", 499), 25_948);
    assert.equal(yearlyCost("biweekly", 1_000), 26_000);
    assert.equal(yearlyCost("semimonthly", 1_000), 24_000);
    assert.equal(yearlyCost("quarterly", 3_000), 12_000);
    assert.equal(yearlyCost("annual", 13_999), 13_999);
  });
});

describe("auditSubscriptions", () => {
  test("a steady subscription: price, a year of it, what was paid, the next charge", () => {
    const [a] = auditSubscriptions([sub({ key: "netflix", charges: monthly("2025-11", 9, Array(13).fill(-1_549)) })], ctx(), TODAY);
    assert.equal(a.state, "active");
    assert.equal(a.priceCents, 1_549);
    assert.equal(a.yearlyCents, 18_588);
    assert.equal(a.paidYearCents, 12 * 1_549, "the charge on 2025-11-09 is more than a year ago");
    assert.equal(a.change, null);
    assert.equal(a.lastCharge, "2026-11-09");
    assert.equal(a.nextCharge, "2026-12-09");
    assert.deepEqual(a.flags, []);
  });

  test("a price rise: from, to, when, and what it adds to a year", () => {
    const charges = monthly("2025-11", 9, [...Array(9).fill(-1_549), ...Array(4).fill(-1_799)]);
    const [a] = auditSubscriptions([sub({ key: "netflix", charges })], ctx(), TODAY);
    assert.deepEqual(a.change, { fromCents: 1_549, toCents: 1_799, date: "2026-08-09", yearlyDeltaCents: 3_000 });
    assert.equal(a.priceCents, 1_799);
    assert.deepEqual(flags(a), ["price_up"]);
    assert.deepEqual(
      a.levels.map((l) => [l.priceCents, l.count]),
      [
        [1_549, 9],
        [1_799, 4],
      ],
    );
  });

  test("a price drop is a change but not a rise", () => {
    const charges = monthly("2026-03", 9, [-2_299, -2_299, -2_299, -2_299, -1_799, -1_799, -1_799, -1_799, -1_799]);
    const [a] = auditSubscriptions([sub({ key: "gym", charges })], ctx(), TODAY);
    assert.equal(a.change?.toCents, 1_799);
    assert.deepEqual(flags(a), []);
    assert.equal(auditTotals([a], TODAY).rises, 0);
  });

  test("a rise more than a year ago is history, not a flag", () => {
    const charges = monthly("2025-08", 1, [-999, -999, -999, -1_299, ...Array(12).fill(-1_299)]);
    const [a] = auditSubscriptions([sub({ key: "music", charges })], ctx(), "2026-11-05");
    assert.equal(a.change?.date, "2025-11-01");
    assert.deepEqual(flags(a), []);
  });

  test("a tracked amount behind today's price is stale; one within a percent is not", () => {
    const charges = monthly("2026-01", 12, [...Array(6).fill(-1_599), ...Array(5).fill(-1_699)]);
    const [stale] = auditSubscriptions([sub({ key: "s1", seriesId: "s1", trackedCents: -1_599, charges })], ctx(), TODAY);
    assert.equal(stale.staleTrackedCents, 1_599);
    const [fine] = auditSubscriptions([sub({ key: "s2", seriesId: "s2", trackedCents: -1_690, charges })], ctx(), TODAY);
    assert.equal(fine.staleTrackedCents, null);
  });

  test("nothing else charged to its account for 90 days looks forgotten", () => {
    const charges = monthly("2025-11", 3, Array(13).fill(-899));
    const quiet = { otherOutflows: 0, earliest: "2025-06-01" as ISODate };
    const [a] = auditSubscriptions([sub({ key: "hulu", charges })], ctx({ card: quiet }), TODAY);
    assert.deepEqual(flags(a), ["only_charge"]);
    // An account whose history is younger than the quiet window says nothing yet.
    const [b] = auditSubscriptions([sub({ key: "hulu", charges })], ctx({ card: { otherOutflows: 0, earliest: "2026-09-01" } }), TODAY);
    assert.deepEqual(flags(b), []);
  });

  test("the same service from two accounts is a duplicate; two plans of one company on one card are not", () => {
    const hulu = monthly("2026-03", 5, Array(9).fill(-1_899));
    const audits = auditSubscriptions(
      [sub({ key: "a|hulu", accountId: "card", merchantKey: "hulu", charges: hulu }), sub({ key: "b|hulu", accountId: "checking", merchantKey: "hulu", charges: hulu })],
      ctx({ checking: busy }),
      TODAY,
    );
    assert.deepEqual(audits.map(flags), [["duplicate"], ["duplicate"]]);
    assert.equal(audits.find((a) => a.key === "a|hulu")!.flags[0].otherKey, "b|hulu");

    const apple = auditSubscriptions(
      [
        sub({ key: "icloud", merchantKey: "apple com bill", charges: monthly("2026-03", 17, Array(9).fill(-299)) }),
        sub({ key: "music", merchantKey: "apple com bill", charges: monthly("2026-03", 2, Array(9).fill(-1_099)) }),
      ],
      ctx(),
      TODAY,
    );
    assert.deepEqual(apple.map(flags), [[], []]);
  });

  test("a recent first charge on an account with older history is new", () => {
    const charges = monthly("2026-08", 14, [-1_299, -1_299, -1_299, -1_299]);
    const [a] = auditSubscriptions([sub({ key: "trial", charges })], ctx(), TODAY);
    assert.deepEqual(flags(a), ["new"]);
    const [b] = auditSubscriptions([sub({ key: "trial", charges })], ctx({ card: { otherOutflows: 30, earliest: "2026-08-01" } }), TODAY);
    assert.deepEqual(flags(b), [], "the account's history starts with it");
  });

  test("a yearly charge within 30 days renews soon; a monthly one never does", () => {
    const charges = [{ date: "2025-12-01" as ISODate, amountCents: -13_999 }];
    const [a] = auditSubscriptions([sub({ key: "disney", frequency: "annual", charges })], ctx(), TODAY);
    assert.equal(a.nextCharge, "2026-12-01");
    assert.equal(a.yearlyCents, 13_999);
    assert.deepEqual(flags(a), ["renews_soon"]);
    const [b] = auditSubscriptions([sub({ key: "disney", frequency: "annual", charges })], ctx(), "2026-10-20");
    assert.deepEqual(flags(b), []);
  });

  test("a charge a few days late is still the next one, not skipped", () => {
    const [a] = auditSubscriptions([sub({ key: "radio", charges: monthly("2026-03", 3, Array(8).fill(-1_099)) })], ctx(), "2026-11-07");
    assert.equal(a.lastCharge, "2026-10-03");
    assert.equal(a.state, "active");
    assert.equal(a.nextCharge, "2026-11-03", "due four days ago, not December");
    const charges = [{ date: "2025-11-12" as ISODate, amountCents: -6_500 }];
    const [b] = auditSubscriptions([sub({ key: "costco", frequency: "annual", charges })], ctx(), "2026-11-15");
    assert.equal(b.nextCharge, "2026-11-12");
    assert.deepEqual(flags(b), ["renews_soon"], "a renewal that's late stays worth a look");
  });

  test("Keep it quiets what arose before it; a later rise still shows", () => {
    const charges = monthly("2025-11", 3, [...Array(11).fill(-899), -999, -999]);
    const quiet = ctx({ card: { otherOutflows: 0, earliest: "2025-06-01" } });
    const before = auditSubscriptions([sub({ key: "hulu", charges, reviewedOn: "2026-09-15" })], quiet, TODAY);
    assert.deepEqual(flags(before[0]), ["price_up"], "the rise on 2026-10-03 came after the review");
    const after = auditSubscriptions([sub({ key: "hulu", charges, reviewedOn: "2026-10-10" })], quiet, TODAY);
    assert.deepEqual(flags(after[0]), []);
    const longAgo = auditSubscriptions([sub({ key: "hulu", charges, reviewedOn: "2025-10-01" })], quiet, TODAY);
    assert.deepEqual(flags(longAgo[0]), ["only_charge", "price_up"], "a review over a year old has run out");
  });

  test("stopped and paused: no flags, except a charge after the pause", () => {
    const charges = monthly("2026-01", 5, Array(6).fill(-1_099));
    const [stopped] = auditSubscriptions([sub({ key: "old", seriesId: "old", charges })], ctx(), TODAY);
    assert.equal(stopped.state, "stopped");
    assert.equal(stopped.nextCharge, null);
    const [paused] = auditSubscriptions([sub({ key: "p", seriesId: "p", active: false, pausedOn: "2026-07-01", charges: monthly("2026-03", 5, Array(9).fill(-1_099)) })], ctx(), TODAY);
    assert.equal(paused.state, "paused");
    assert.deepEqual(flags(paused), ["charged_after_pause"]);
    const [kept] = auditSubscriptions(
      [sub({ key: "p", seriesId: "p", active: false, pausedOn: "2026-07-01", reviewedOn: "2026-11-19", charges: monthly("2026-03", 5, Array(9).fill(-1_099)) })],
      ctx(),
      TODAY,
    );
    assert.deepEqual(flags(kept), ["charged_after_pause"], "a review doesn't quiet it: resuming does");
    const [quietPause] = auditSubscriptions([sub({ key: "q", seriesId: "q", active: false, pausedOn: "2026-10-01", charges })], ctx(), TODAY);
    assert.deepEqual(flags(quietPause), []);
  });

  test("charges that don't read as a price fall back to the reference amount", () => {
    const charges = monthly("2026-03", 5, [-1_000, -1_800, -1_100, -1_700, -1_200, -1_600, -1_300, -1_500, -1_400]);
    const [a] = auditSubscriptions([sub({ key: "x", referenceCents: -1_400, charges })], ctx(), TODAY);
    assert.equal(a.priceCents, 1_400);
    assert.deepEqual(a.levels, []);
    assert.equal(a.change, null);
  });
});

describe("auditTotals", () => {
  test("adds running subscriptions; paid counts every one", () => {
    const steady = sub({ key: "a", charges: monthly("2026-05", 9, Array(7).fill(-1_000)) });
    const rose = sub({ key: "b", merchantKey: "b", charges: monthly("2026-05", 9, [-500, -500, -500, -500, -500, -700, -700]) });
    const stopped = sub({ key: "c", merchantKey: "c", charges: monthly("2026-03", 9, [-2_000, -2_000, -2_000]) });
    const t = auditTotals(auditSubscriptions([steady, rose, stopped], ctx(), TODAY), TODAY);
    assert.equal(t.count, 2);
    assert.equal(t.yearlyCents, 12_000 + 8_400);
    assert.equal(t.monthlyCents, 1_700);
    assert.equal(t.paidYearCents, 7_000 + 3_900 + 6_000);
    assert.equal(t.rises, 1);
    assert.equal(t.risesYearlyCents, 2_400);
    assert.equal(t.worthALook, 1);
  });
});

describe("pickChargeGroup", () => {
  const group = (accountId: string, merchantKey: string, amounts: number[]) => ({ accountId, merchantKey, charges: monthly("2026-05", 9, amounts) });

  test("prefers the series' own merchant key over a related one", () => {
    const prime = group("card", "amazon prime", [-1_499, -1_499, -1_499]);
    const store = group("card", "amazon", [-1_299, -2_100, -899, -1_650, -1_420]);
    assert.equal(pickChargeGroup({ accountId: "card", merchantKey: "amazon prime", amountCents: -1_499 }, [store, prime]), prime);
  });

  test("only its own account when it has one; any account when it has none", () => {
    const g = group("checking", "gym", [-4_200, -4_200]);
    assert.equal(pickChargeGroup({ accountId: "card", merchantKey: "gym", amountCents: -4_200 }, [g]), null);
    assert.equal(pickChargeGroup({ accountId: null, merchantKey: "gym", amountCents: -4_200 }, [g]), g);
  });

  test("needs charges near the tracked amount", () => {
    const g = group("card", "gym", [-15_000, -15_000]);
    assert.equal(pickChargeGroup({ accountId: "card", merchantKey: "gym", amountCents: -4_200 }, [g]), null);
  });
});

describe("chargesNear", () => {
  test("keeps half to double the reference, outflows only", () => {
    const charges = [-499, -500, -2_000, -2_001, 1_000, -1_000].map((amountCents, i) => ({ date: addDays("2026-01-01", i), amountCents }));
    assert.deepEqual(
      chargesNear(charges, -1_000).map((c) => c.amountCents),
      [-500, -2_000, -1_000],
    );
  });
});
