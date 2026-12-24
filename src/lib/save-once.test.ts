import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SaveOnce } from "./save-once";

/** A save that answers when told to, counting how often it ran. */
function counted() {
  let runs = 0;
  return { save: async () => ({ id: ++runs }), runs: () => runs };
}

describe("SaveOnce", () => {
  it("does the same save once, and gives the first answer again", async () => {
    const once = new SaveOnce();
    const c = counted();
    assert.deepEqual(await once.run("a", "lot", c.save), { kind: "new", value: { id: 1 } });
    assert.deepEqual(await once.run("a", "lot", c.save), { kind: "again", value: { id: 1 } });
    assert.equal(c.runs(), 1);
  });

  it("another form's save, or another person's, is its own", async () => {
    const once = new SaveOnce();
    const c = counted();
    await once.run("alex:1", "lot", c.save);
    await once.run("alex:2", "lot", c.save);
    await once.run("jordan:1", "lot", c.save);
    assert.equal(c.runs(), 3);
  });

  it("does nothing when the second try says something else than what was saved", async () => {
    const once = new SaveOnce();
    const c = counted();
    await once.run("a", "10 shares", c.save);
    assert.deepEqual(await once.run("a", "12 shares", c.save), { kind: "changed" });
    assert.equal(c.runs(), 1);
  });

  it("waits for a first try still running", async () => {
    const once = new SaveOnce();
    let finish: (n: number) => void = () => {};
    const first = once.run("a", "x", () => new Promise<number>((r) => (finish = r)));
    const second = once.run("a", "x", async () => 2);
    finish(1);
    assert.deepEqual(await Promise.all([first, second]), [
      { kind: "new", value: 1 },
      { kind: "again", value: 1 },
    ]);
  });

  it("runs again after a first try that failed, once even when two are waiting", async () => {
    const once = new SaveOnce();
    const c = counted();
    let fail: (e: Error) => void = () => {};
    const first = once.run("a", "x", () => new Promise<never>((_, no) => (fail = no)));
    const waiting = [once.run("a", "x", c.save), once.run("a", "x", c.save)];
    fail(new Error("Enter an amount."));
    await assert.rejects(first, /Enter an amount/);
    assert.deepEqual((await Promise.all(waiting)).map((r) => r.kind).sort(), ["again", "new"]);
    assert.equal(c.runs(), 1);
    // A refused save can be put right and sent again.
    await assert.rejects(once.run("b", "x", async () => Promise.reject(new Error("no"))));
    assert.equal((await once.run("b", "y", c.save)).kind, "new");
  });

  it("forgets after half an hour, and keeps only so many", async () => {
    let now = 0;
    const once = new SaveOnce(() => now);
    const c = counted();
    await once.run("a", "x", c.save);
    now = 29 * 60_000;
    assert.equal((await once.run("a", "x", c.save)).kind, "again");
    now = 31 * 60_000;
    assert.equal((await once.run("a", "x", c.save)).kind, "new");
    for (let i = 0; i < 600; i++) await once.run(`k${i}`, "x", c.save);
    assert.equal((await once.run("k599", "x", c.save)).kind, "again");
    assert.equal((await once.run("k0", "x", c.save)).kind, "new");
  });
});
