import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

/**
 * A pending row becomes its posted one (`takeOver`), split included. Only when the posted row is here already as a row of its
 * own does the split move to another row (`giveToPosted`), and that goes through `carrySplitTo`, which keeps a person's
 * transfer pair and dissolves an automatic one. `applySplitParts` directly only re-fits a row's own split to a new amount
 * (a row that is split already, so never paired).
 */
describe("the sync engine's split carries", () => {
  const source = readFileSync(new URL("./sync-engine.ts", import.meta.url), "utf8");

  test("the one carry to another row uses carrySplitTo", () => {
    assert.equal(source.match(/await carrySplitTo\(/g)?.length, 1);
  });

  test("applySplitParts is called only to re-fit a row's own split", () => {
    const calls = source.match(/await applySplitParts\([^)]*\)/g) ?? [];
    assert.equal(calls.length, 2);
    for (const call of calls) assert.match(call, /applySplitParts\(tx, (ex|row)\.id, amountCents,/);
  });
});
