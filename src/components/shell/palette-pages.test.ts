import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { paletteMatch } from "./palette-pages";

describe("palette matching", () => {
  it("needs every word, not scattered letters", () => {
    assert.equal(paletteMatch("x", "costco", ["Data coverage", "Accounts"]), 0);
    assert.ok(paletteMatch("x", "costco", ["Costco Whse"]) > 0);
    assert.equal(paletteMatch("x", "costco gas", ["Costco Whse"]), 0);
  });

  it("ranks the start of the name above the start of a word above inside a word", () => {
    const first = paletteMatch("x", "cash", ["Cash flow", "Reports"]);
    const word = paletteMatch("x", "flow", ["Cash flow", "Reports"]);
    const inside = paletteMatch("x", "ash", ["Cash flow", "Reports"]);
    assert.ok(first > word && word > inside && inside > 0);
  });

  it("matches the value when there are no keywords, and everything when nothing is typed", () => {
    assert.ok(paletteMatch("Sync now", "sync") > 0);
    assert.equal(paletteMatch("Sync now", "  "), 1);
  });
});
