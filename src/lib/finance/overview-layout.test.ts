import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_OVERVIEW_LAYOUT,
  isDefaultOverviewLayout,
  moveOverviewCard,
  normalizeOverviewLayout,
  setOverviewCardShown,
  setOverviewCardWide,
} from "./overview-layout";

describe("overview layout", () => {
  it("reads nothing as the default", () => {
    assert.deepEqual(normalizeOverviewLayout(null), DEFAULT_OVERVIEW_LAYOUT);
    assert.deepEqual(normalizeOverviewLayout("x"), DEFAULT_OVERVIEW_LAYOUT);
    assert.ok(isDefaultOverviewLayout(normalizeOverviewLayout({})));
  });

  it("drops unknown ids and repeats", () => {
    const l = normalizeOverviewLayout({
      order: ["bills", "bills", "gone", "netWorth", "safeToSpend", "cashFlow", "spending", "review"],
      hidden: ["gone", "spending"],
      wide: ["bills", "nope"],
    });
    // "watchlists" is missing, so it joins after "bills", the card before it by default.
    assert.deepEqual(l.order, ["bills", "watchlists", "netWorth", "safeToSpend", "cashFlow", "spending", "review"]);
    assert.deepEqual(l.hidden, ["spending"]);
    assert.deepEqual(l.wide, ["bills"]);
  });

  it("puts a card the stored layout doesn't know at its default place, shown, at its default width", () => {
    // Stored before "review" existed: it joins after "spending", wide by default.
    const l = normalizeOverviewLayout({ order: ["spending", "netWorth", "safeToSpend", "cashFlow", "bills"], hidden: [], wide: [] });
    assert.deepEqual(l.order, ["spending", "review", "netWorth", "safeToSpend", "cashFlow", "bills", "watchlists"]);
    assert.deepEqual(l.wide, ["review"]);
    assert.deepEqual(l.hidden, []);
  });

  it("moves, hides and widens without losing a card", () => {
    let l = structuredClone(DEFAULT_OVERVIEW_LAYOUT);
    l = moveOverviewCard(l, "bills", -1);
    assert.deepEqual(l.order.slice(-3), ["bills", "review", "watchlists"]);
    assert.equal(moveOverviewCard(l, "netWorth", -1), l);
    l = setOverviewCardShown(l, "spending", false);
    l = setOverviewCardShown(l, "spending", false);
    assert.deepEqual(l.hidden, ["spending"]);
    l = setOverviewCardWide(l, "bills", true);
    l = setOverviewCardWide(l, "netWorth", false);
    assert.deepEqual(l.wide, ["cashFlow", "bills", "review"]);
    assert.equal(isDefaultOverviewLayout(l), false);
    assert.equal(new Set(l.order).size, 7);
  });
});
