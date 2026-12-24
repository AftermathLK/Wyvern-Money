import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobOutcome, runSteps, stepsLeft, type Step } from "./steps";

const step = (name: string, run: Step["run"] = async () => undefined): Step => ({ name, run });

describe("runSteps", () => {
  it("runs every step in turn, past the ones that fail, and names those", async () => {
    const ran: string[] = [];
    const errors: string[] = [];
    const does = (name: string, fails = false) =>
      step(name, async () => {
        ran.push(name);
        if (fails) throw new Error(`no ${name}`);
      });
    const failed = await runSteps([does("a", true), does("b"), does("c", true), does("d")], (name, err) => errors.push(`${name}: ${(err as Error).message}`));
    assert.deepEqual(ran, ["a", "b", "c", "d"]);
    assert.deepEqual(failed, ["a", "c"]);
    assert.deepEqual(errors, ["a: no a", "c: no c"]);
  });
  it("counts a step that throws before it awaits anything", async () => {
    const thrower = step("a", () => {
      throw new Error("at once");
    });
    assert.deepEqual(await runSteps([thrower, step("b")], () => undefined), ["a"]);
  });
});

describe("stepsLeft", () => {
  const steps = [step("bills"), step("low balance"), step("digest")];
  const names = (run: Parameters<typeof stepsLeft>[0]) => stepsLeft(run, "2026-03-20", steps).map((s) => s.name);
  it("is everything on a new day, nothing once done, and only what failed after that", () => {
    assert.deepEqual(names(undefined), ["bills", "low balance", "digest"]);
    assert.deepEqual(names("2026-03-19"), ["bills", "low balance", "digest"]);
    assert.deepEqual(names("2026-03-20"), []);
    assert.deepEqual(names({ date: "2026-03-20", left: ["bills"] }), ["bills"]);
    assert.deepEqual(names({ date: "2026-03-19", left: ["bills"] }), ["bills", "low balance", "digest"]);
  });
});

describe("jobOutcome", () => {
  it("is the summary, or an error naming each failed part once", () => {
    assert.equal(jobOutcome("3 sent", []), "3 sent");
    assert.throws(() => jobOutcome("3 sent", ["bill reminders", "budget alerts", "bill reminders"]), {
      message: "Failed: bill reminders, budget alerts (the server log says why). The rest ran.",
      summary: "3 sent",
    });
  });
});
