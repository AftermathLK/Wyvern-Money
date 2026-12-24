import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runInTurn, type FileOutcome } from "./bulk-run";

interface Out extends FileOutcome {
  name: string;
  note?: string;
}

const waiting = (name: string): Out => ({ name, open: "waiting" });

describe("runInTurn", () => {
  it("sends every file in order and hands on what is settled", async () => {
    const seen: string[] = [];
    const out = await runInTurn(["a", "b", "c"], null, waiting, async (name, n, settled) => {
      seen.push(`${n}${name}:${settled.map((s) => s.name).join("")}`);
      return { name };
    });
    assert.deepEqual(seen, ["0a:", "1b:a", "2c:ab"]);
    assert.deepEqual(out, [{ name: "a" }, { name: "b" }, { name: "c" }]);
  });

  it("a file the server refuses is settled: the rest still go", async () => {
    const out = await runInTurn(["a", "b"], null, waiting, async (name): Promise<Out> => (name === "a" ? { name, note: "Nothing new." } : { name }));
    assert.deepEqual(out, [{ name: "a", note: "Nothing new." }, { name: "b" }]);
  });

  it("stops at a lost answer, then goes on from that file without sending the settled ones again", async () => {
    let offline = true;
    const sent: string[] = [];
    const send = async (name: string, _n: number, settled: Out[]): Promise<Out> => {
      sent.push(`${name}:${settled.map((s) => s.name).join("")}`);
      return offline && name === "b" ? { name, open: "unsure" } : { name };
    };
    const first = await runInTurn(["a", "b", "c"], null, waiting, send);
    assert.deepEqual(first, [{ name: "a" }, { name: "b", open: "unsure" }, { name: "c", open: "waiting" }]);
    assert.deepEqual(sent, ["a:", "b:a"]);

    const still = await runInTurn(["a", "b", "c"], first, waiting, send);
    assert.deepEqual(still, first);
    offline = false;
    const last = await runInTurn(["a", "b", "c"], still, waiting, send);
    assert.deepEqual(last, [{ name: "a" }, { name: "b" }, { name: "c" }]);
    assert.deepEqual(sent, ["a:", "b:a", "b:a", "b:a", "c:ab"]);
  });
});
