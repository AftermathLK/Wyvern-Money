import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { runOneAtATime, type Runs } from "./run-again";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 5, 12, minute));

/** A run that waits until it is let go, so a test can ask again while it is under way. */
function held() {
  const from: Date[] = [];
  const waiting: (() => void)[] = [];
  const run = (since: Date) => {
    from.push(since);
    return new Promise<void>((resolve) => waiting.push(resolve));
  };
  const finish = async () => {
    waiting.shift()!();
    await new Promise((r) => setImmediate(r));
  };
  return { from, run, finish };
}

describe("runOneAtATime", () => {
  test("asked again while running: one more run afterwards, from the earliest time asked for", async () => {
    const runs: Runs = new Map();
    const { from, run, finish } = held();
    const first = runOneAtATime(runs, "h", at(0), run);
    await runOneAtATime(runs, "h", at(3), run);
    await runOneAtATime(runs, "h", at(2), run);
    await runOneAtATime(runs, "h", at(4), run);
    assert.deepEqual(from, [at(0)], "never two at once");
    await finish();
    assert.deepEqual(from, [at(0), at(2)]);
    // Asked for during the second run: a third one.
    await runOneAtATime(runs, "h", at(9), run);
    await finish();
    assert.deepEqual(from, [at(0), at(2), at(9)]);
    await finish();
    await first;
    assert.equal(runs.size, 0);
  });

  test("nothing asked for meanwhile: one run, and the next call starts afresh", async () => {
    const runs: Runs = new Map();
    const from: Date[] = [];
    const run = async (since: Date) => void from.push(since);
    await runOneAtATime(runs, "h", at(0), run);
    await runOneAtATime(runs, "h", at(1), run);
    assert.deepEqual(from, [at(0), at(1)]);
    assert.equal(runs.size, 0);
  });

  test("households don't wait for each other", async () => {
    const runs: Runs = new Map();
    const { from, run, finish } = held();
    const one = runOneAtATime(runs, "a", at(0), run);
    const two = runOneAtATime(runs, "b", at(1), run);
    assert.deepEqual(from, [at(0), at(1)]);
    await finish();
    await finish();
    await Promise.all([one, two]);
    assert.equal(runs.size, 0);
  });

  test("a run that throws leaves nothing behind that would block the next one", async () => {
    const runs: Runs = new Map();
    await assert.rejects(runOneAtATime(runs, "h", at(0), () => Promise.reject(new Error("no"))));
    assert.equal(runs.size, 0);
  });
});
