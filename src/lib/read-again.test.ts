import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { NO_ANSWER_EVENT } from "./call-action";
import { readAgain, readAgainWhenBack } from "./read-again";

type Globals = { document?: unknown; window?: unknown };
const g = globalThis as Globals;
const realFetch = globalThis.fetch;

/** A page: whether the app answers (per try), a form is open or a field has the cursor. */
function page(answers: boolean[], opts: { open?: boolean; typing?: () => boolean } = {}) {
  const seen = { refreshed: 0, asked: 0, handedOver: 0 };
  globalThis.fetch = (async () => {
    if (!answers[seen.asked++]) throw new TypeError("Failed to fetch");
    return new Response("{}");
  }) as typeof fetch;
  g.document = { querySelector: () => (opts.open ? {} : null), activeElement: { matches: () => opts.typing?.() ?? false } };
  g.window = { dispatchEvent: (e: Event) => (seen.handedOver += e.type === NO_ANSWER_EVENT ? 1 : 0) };
  return { seen, router: { refresh: () => void seen.refreshed++ } };
}
async function pass(ms: number) {
  for (let i = 0; i < ms / 3000; i++) {
    for (let j = 0; j < 10; j++) await Promise.resolve();
    await new Promise((r) => setImmediate(r));
    mock.timers.tick(3000);
  }
  await new Promise((r) => setImmediate(r));
}

afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  delete g.document;
  delete g.window;
});

describe("reading the page again", () => {
  it("at once after an answer, never before the app is back", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const { seen, router } = page([false, false, true]);
    readAgain(router, { ok: false, error: "No." });
    assert.deepEqual([seen.refreshed, seen.asked], [1, 0]);
    readAgain(router, { ok: false, error: "?", lost: "updated" });
    assert.deepEqual([seen.refreshed, seen.asked], [1, 0], "an older page keeps what it shows: a reload is the person's choice");
    readAgain(router, { ok: false, error: "?", lost: "no-answer" });
    await pass(3000);
    assert.equal(seen.refreshed, 1);
    await pass(6000);
    assert.deepEqual([seen.refreshed, seen.asked], [2, 3]);
  });

  it("not while a form is open or something is being typed", async () => {
    const open = page([true], { open: true });
    await readAgainWhenBack(open.router);
    assert.deepEqual(open.seen, { refreshed: 0, asked: 1, handedOver: 1 });

    mock.timers.enable({ apis: ["setTimeout"] });
    let typing = true;
    const field = page([true, true, true], { typing: () => typing });
    void readAgainWhenBack(field.router);
    await pass(3000);
    assert.equal(field.seen.refreshed, 0);
    typing = false;
    await pass(3000);
    assert.equal(field.seen.refreshed, 1);
  });
});
