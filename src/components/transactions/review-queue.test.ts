import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dialogRowIds, mergeReloaded, newerRow, nextWaiting, queueIds, reloadIds, reportedVersion, reviewStateOf, stepsAfterFailed, suggestionSource, withOpenSteps } from "./review-queue";
import type { DialogState, Row } from "./rows";

const row = (id: string, needsReview = true, editable = true) => ({ id, needsReview, editable });

describe("quick review queue", () => {
  it("keeps the starting order and adds newly waiting rows at the end", () => {
    assert.deepEqual(queueIds(["a", "b"], [row("b"), row("c"), row("a"), row("d", false), row("e", true, false)]), ["a", "b", "c"]);
  });

  it("keeps a row it already walked past even after it leaves the data", () => {
    assert.deepEqual(queueIds(["a", "b", "c"], [row("c")]), ["a", "b", "c"]);
  });

  it("finds the next waiting row, or the end", () => {
    const waiting = new Set(["b", "d"]);
    const ids = ["a", "b", "c", "d"];
    assert.equal(nextWaiting(ids, 0, (id) => waiting.has(id)), 1);
    assert.equal(nextWaiting(ids, 2, (id) => waiting.has(id)), 3);
    assert.equal(nextWaiting(ids, 4, (id) => waiting.has(id)), 4);
    assert.equal(nextWaiting(ids, -3, (id) => waiting.has(id)), 1);
  });

  it("starts a step from what the one before it, still on its way, changes", () => {
    const before = { categoryId: null, categorizedBy: "none" as const, needsReview: true, isExcluded: false, isTransfer: false, transferUserSet: false };
    const exclude = { id: "a", before };
    const now = withOpenSteps({ id: "a", ...before }, [{ step: { id: "b" }, changes: { needsReview: false } }, { step: exclude, changes: { isExcluded: true } }]);
    assert.deepEqual([now.isExcluded, now.needsReview], [true, true]);
    const accept = { id: "a", before: reviewStateOf(now) };
    const other = { id: "b", before };
    assert.equal(accept.before.isExcluded, true, "undoing the accept leaves it excluded");
    assert.deepEqual(stepsAfterFailed([other, exclude, accept, other], exclude, { isExcluded: true }), [other, { id: "a", before }, other]);
  });

  it("captures what a step can change", () => {
    assert.deepEqual(
      reviewStateOf({ categoryId: "x", categorizedBy: "ai", needsReview: true, isExcluded: false, isTransfer: false, transferUserSet: false }),
      { categoryId: "x", categorizedBy: "ai", needsReview: true, isExcluded: false, isTransfer: false, transferUserSet: false },
    );
  });

  it("names where a suggestion came from", () => {
    const base = { categorizedBy: "memory", categoryId: "x", isSplit: false, isTransfer: false };
    assert.equal(suggestionSource(base), "From what you've picked before");
    assert.equal(suggestionSource({ ...base, categoryId: null }), "No category yet");
    assert.equal(suggestionSource({ ...base, isSplit: true, categorizedBy: "rule" }), "Split by a rule");
    assert.equal(suggestionSource({ ...base, isTransfer: true }), "Marked as a transfer");
  });
});

describe("quick review keeps each row's version current", () => {
  it("reads the version an action reported, single or bulk", () => {
    assert.equal(reportedVersion({ version: 7 }, "a"), 7);
    assert.equal(reportedVersion({ updated: 2, versions: { a: 4, b: 9 } }, "b"), 9);
    assert.equal(reportedVersion({ updated: 2, versions: { a: 4 } }, "z"), null);
    assert.equal(reportedVersion(null, "a"), null);
    assert.equal(reportedVersion({ version: "7" }, "a"), null);
  });

  it("a dialog gets the newer copy: the page's own once a settled row left the server's list", () => {
    const listed = { id: "a", version: 3 };
    const known = { id: "a", version: 5 };
    assert.equal(newerRow(listed, known), known);
    assert.equal(newerRow(known, listed), known);
    assert.equal(newerRow(undefined, known), known);
    assert.equal(newerRow(listed, undefined), listed);
    assert.equal(newerRow(listed, { id: "a", version: 3 }), listed);
  });

  it("reads every row a dialog acted on again, even one the pre-revalidation list still holds", () => {
    const tx = { id: "t1" } as Row;
    // The closing dialog's closure: its server list still holds t1 at the version from before the split.
    const freshBefore = new Map([["t1", { id: "t1", version: 3 }]]);
    const wanted = reloadIds(dialogRowIds({ kind: "split", tx }));
    assert.deepEqual(wanted, ["t1"]);
    assert.ok(freshBefore.has("t1"), "being in that list is no reason to skip it");
    assert.deepEqual(reloadIds(["a", "b", "a", ""]), ["a", "b"]);
    assert.deepEqual(reloadIds([]), []);
  });

  it("the reloaded copy replaces a stale one, and a newer one already known stays", () => {
    const seen = new Map([
      ["t1", { id: "t1", version: 3 }],
      ["t2", { id: "t2", version: 9 }],
    ]);
    const merged = mergeReloaded(seen, [
      { id: "t1", version: 4 },
      { id: "t2", version: 8 },
      { id: "t3", version: 1 },
    ]);
    assert.equal(merged.get("t1")?.version, 4);
    assert.equal(merged.get("t2")?.version, 9);
    assert.equal(merged.get("t3")?.version, 1);
    assert.equal(seen.get("t1")?.version, 3, "the old map is left as it was");
    // Once revalidation drops t1 from the server's list, the dialog reads the page's own copy: the new version.
    assert.equal(newerRow(undefined, merged.get("t1"))?.version, 4);
  });

  it("names the rows a dialog acted on", () => {
    const tx = { id: "t1" } as Row;
    assert.deepEqual(dialogRowIds(null as unknown as DialogState), []);
    assert.deepEqual(dialogRowIds({ kind: "split", tx }), ["t1"]);
    assert.deepEqual(dialogRowIds({ kind: "household", ids: ["t1", "t2"], initial: null }), ["t1", "t2"]);
    assert.deepEqual(dialogRowIds({ kind: "entry", target: { mode: "edit", tx } } as DialogState), ["t1"]);
    assert.deepEqual(dialogRowIds({ kind: "entry", target: { mode: "add" } } as unknown as DialogState), []);
  });
});
