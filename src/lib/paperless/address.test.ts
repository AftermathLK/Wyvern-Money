import assert from "node:assert/strict";
import { test } from "node:test";
import { mayUsePaperless, paperlessServer } from "./address";

test("a member links only a Paperless server the household allowed", () => {
  const allowed = [paperlessServer("http://192.168.1.10:8000/paperless")];
  assert.deepEqual(allowed, ["http://192.168.1.10:8000"]);
  assert.equal(mayUsePaperless("member", "http://192.168.1.10:8000", allowed), true);
  assert.equal(mayUsePaperless("member", "http://192.168.1.10:8000/other", allowed), true);
  for (const other of ["http://192.168.1.10:8001", "https://192.168.1.10:8000", "http://192.168.1.1", "http://192.168.1.10:800"]) {
    assert.equal(mayUsePaperless("member", other, allowed), false, other);
  }
  assert.equal(mayUsePaperless("member", "http://192.168.1.10:8000", []), false);
  for (const role of ["owner", "admin"] as const) assert.equal(mayUsePaperless(role, "http://192.168.1.99", []), true);
});
