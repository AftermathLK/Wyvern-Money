import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redirect } from "next/navigation";
import type { FormState } from "./actions/result";
import { callAction, formAction, NO_ANSWER, NO_ANSWER_EVENT, NO_ANSWER_READ } from "./call-action";

describe("callAction", () => {
  it("passes the action's own answer on", async () => {
    assert.deepEqual(await callAction(async () => ({ ok: true as const, data: 1 }), "No answer."), { ok: true, data: 1 });
    assert.deepEqual(await callAction(async () => ({ ok: false as const, error: "No." }), "No answer."), { ok: false, error: "No." });
  });
  it("turns a lost connection into an error the form can show", async () => {
    const lost = callAction(async () => {
      throw new TypeError("Failed to fetch");
    }, "No answer.");
    assert.deepEqual(await lost, { ok: false, error: "No answer.", lost: "no-answer" });
  });
  it("lets a redirect through", async () => {
    await assert.rejects(callAction(async () => redirect("/login"), "No answer."), /NEXT_REDIRECT/);
  });
  it("tells the page it may be out of date, unless the call only read something", async () => {
    const heard: string[] = [];
    const g = globalThis as { window?: unknown };
    g.window = { dispatchEvent: (e: Event) => heard.push(e.type) };
    try {
      const drop = async () => {
        throw new TypeError("Failed to fetch");
      };
      assert.deepEqual(await callAction(drop), { ok: false, error: NO_ANSWER, lost: "no-answer" });
      assert.deepEqual(heard, [NO_ANSWER_EVENT]);
      await callAction(drop, NO_ANSWER_READ);
      await callAction(async () => ({ ok: false as const, error: "No." }));
      assert.equal(heard.length, 1);
    } finally {
      delete g.window;
    }
  });
});

describe("formAction", () => {
  const form = new FormData();
  form.set("email", "alex@example.test");
  form.set("password", "typed");
  it("passes the action's own answer on", async () => {
    const answer: FormState = { error: "Wrong password.", values: { email: "x" } };
    assert.equal(await formAction(async () => answer, ["email"])({}, form), answer);
  });
  it("keeps the named fields when no answer comes, and never a password", async () => {
    const lost = formAction(async () => {
      throw new TypeError("Failed to fetch");
    }, ["email"]);
    assert.deepEqual(await lost({}, form), { error: NO_ANSWER_READ, values: { email: "alex@example.test" } });
  });
  it("lets a redirect through", async () => {
    await assert.rejects(formAction(async () => redirect("/overview"), [])({}, form), /NEXT_REDIRECT/);
  });
});
