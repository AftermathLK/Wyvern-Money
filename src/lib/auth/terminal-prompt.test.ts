import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import { pickPerson } from "./password-reset";
import { ask, PromptCancelled } from "./terminal-prompt";

/** A terminal's two ends: `type` sends keys, `seen` is all that was shown. */
function terminal() {
  const input = new PassThrough();
  const output = new PassThrough();
  let seen = "";
  output.setEncoding("utf8").on("data", (s: string) => (seen += s));
  return { input, output, type: (keys: string) => input.write(keys), seen: () => seen };
}
const shown = () => new Promise((resolve) => setImmediate(resolve));

describe("questions in a terminal", () => {
  test("a hidden answer is read whole and never shown, corrections included", async () => {
    const t = terminal();
    const answer = ask("New password: ", { hidden: true, ...t });
    t.type("Tulip");
    t.type("x\x7f"); // a slip, taken back
    t.type("-Garden 42é\r"); // pasted in one piece
    assert.equal(await answer, "Tulip-Garden 42é");
    await shown();
    assert.match(t.seen(), /^[^T]*New password: /);
    for (const part of ["Tulip", "Garden", "42", "x", "é", "*"]) assert.ok(!t.seen().includes(part), `shows ${part}`);
  });

  test("an ordinary answer is shown as it is typed", async () => {
    const t = terminal();
    const answer = ask("Whose? ", t);
    t.type("2\r");
    assert.equal(await answer, "2");
    await shown();
    assert.ok(t.seen().includes("2"));
  });

  test("one question after the other on the same terminal", async () => {
    const t = terminal();
    const first = ask("One: ", { hidden: true, ...t });
    t.type("first\r");
    assert.equal(await first, "first");
    const second = ask("Two: ", { hidden: true, ...t });
    t.type("second\r");
    assert.equal(await second, "second");
  });

  test("Ctrl+C and Ctrl+D stop it, whatever was typed before", async () => {
    for (const keys of ["\x03", "half\x03", "\x04"]) {
      const t = terminal();
      const answer = ask("New password: ", { hidden: true, ...t });
      t.type(keys);
      await assert.rejects(answer, PromptCancelled);
    }
  });
});

test("whose password: a number of the list or an email in any capitals, else nobody", () => {
  const people = [{ email: "ann@example.test" }, { email: "ben@example.test" }];
  assert.equal(pickPerson(people, " 2 "), people[1]);
  assert.equal(pickPerson(people, "Ann@Example.test"), people[0]);
  for (const typed of ["", "0", "3", "-1", "1.5", "ann", "ann@example.tes"]) assert.equal(pickPerson(people, typed), null, typed);
});
