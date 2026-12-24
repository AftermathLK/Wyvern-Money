import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { randomId } from "./random-id";

describe("randomId", () => {
  it("gives different ids the server's check accepts", () => {
    const ids = Array.from({ length: 200 }, randomId);
    for (const id of ids) assert.ok(z.uuid({ version: "v4" }).safeParse(id).success, id);
    assert.equal(new Set(ids).size, ids.length);
  });
});
