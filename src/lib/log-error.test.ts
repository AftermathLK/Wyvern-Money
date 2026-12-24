import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { keepValuesOutOfTheLog, loggableError } from "@/lib/log-error";

class FakeQueryError extends Error {
  params: unknown[];
  constructor(query: string, params: unknown[], cause: Error) {
    super(`Failed query: ${query}\nparams: ${params.join(",")}`);
    this.params = params;
    this.cause = cause;
  }
}

describe("loggable errors", () => {
  test("a failed query keeps its text and cause, never its parameters", () => {
    const cause = Object.assign(new Error("value too long for type character varying(3)"), { code: "22001", table_name: "accounts", detail: "secret-detail" });
    const out = loggableError(new FakeQueryError("insert into accounts (currency) values ($1)", ["synthetic-secret"], cause));
    assert.equal(out.message, "Failed query: insert into accounts (currency) values ($1)");
    assert.equal(out.cause, "value too long for type character varying(3)");
    assert.equal(out.code, "22001");
    assert.equal(out.table_name, "accounts");
    assert.ok(!JSON.stringify(out).includes("synthetic-secret"));
    assert.ok(!JSON.stringify(out).includes("secret-detail"));
    assert.match(out.stack ?? "", /^\s+at /);
  });

  test("an error nobody caught is logged without a failed query's values too, any other as it is", () => {
    const lines: unknown[][] = [];
    const log = { error: (...a: unknown[]) => void lines.push(a), warn: (...a: unknown[]) => void lines.push(a) };
    keepValuesOutOfTheLog(log);
    const failed = Object.assign(new FakeQueryError("insert into users (email) values ($1)", ["synthetic-secret"], new Error("relation is gone")), { digest: "123" });
    const clash = Object.assign(new Error("duplicate key value violates unique constraint"), { detail: "Key (email)=(synthetic-secret) already exists." });
    const plain = new TypeError("x is not a function");
    log.error("⨯", failed);
    log.error(new Error("page failed", { cause: clash }));
    log.warn(`Failed query: select 1\nparams: synthetic-secret`);
    log.error("⨯", plain);
    assert.ok(!JSON.stringify(lines).includes("synthetic-secret"));
    assert.deepEqual([(lines[0][1] as { digest: string }).digest, (lines[0][1] as { cause: string }).cause], ["123", "relation is gone"]);
    assert.equal(lines[2][0], "Failed query: select 1");
    assert.equal(lines[3][1], plain);
  });

  test("anything thrown that isn't an Error says only its type", () => {
    assert.deepEqual(loggableError("a string with a value"), { thrown: "string" });
  });
});
