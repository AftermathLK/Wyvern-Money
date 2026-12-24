import assert from "node:assert/strict";
import { test } from "node:test";
import { inBatches } from "./in-batches";

const ids = Array.from({ length: 1201 }, (_, i) => String(i));

test("a change to more rows than an action takes goes in turns, each row once", async () => {
  const sent: string[][] = [];
  const res = await inBatches(ids, async (some) => (sent.push(some), { ok: true, data: { updated: some.length } }));
  assert.deepEqual([res, sent.map((s) => s.length), sent.flat()], [{ ok: true, data: { updated: 1201 } }, [500, 500, 201], ids]);
});

test("it stops at the first refusal and says how far it got", async () => {
  let calls = 0;
  const third = async () => (++calls === 2 ? { ok: false as const, error: "Not found." } : { ok: true as const, data: { updated: 500 } });
  assert.deepEqual(await inBatches(ids, third), { ok: false, error: "The first 500 of 1,201 were saved. Then: Not found." });
  assert.equal(calls, 2);
  assert.deepEqual(await inBatches(["a"], async () => ({ ok: false, error: "Not found." })), { ok: false, error: "Not found." });
});

test("no answer halfway: what came before is known, that batch isn't", async () => {
  let calls = 0;
  const res = await inBatches(ids, async () => {
    if (++calls === 3) throw new Error("connection lost");
    return { ok: true, data: { updated: 500 } };
  });
  assert.ok(!res.ok && res.lost === "no-answer");
  assert.match(res.error, /^The first 1,000 of 1,201 were saved\. Then: No answer/);
});
