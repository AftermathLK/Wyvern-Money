import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MAX_REGEX_LENGTH, regexProblem, regexTest } from "./regex";

const matches = (pattern: string, text: string, caseSensitive = false) => regexTest(pattern, caseSensitive)?.(text) ?? null;

describe("rule patterns", () => {
  test("they find what they did in the browser's own engine", () => {
    for (const [pattern, text, expected] of [
      ["^(NETFLIX|HULU)", "netflix.com 866", true],
      ["^(NETFLIX|HULU)", "MY NETFLIX", false],
      ["\\bfee\\b", "LATE FEE", true],
      ["\\bfee\\b", "COFFEE", false],
      ["AMZN.*\\d{4}$", "AMZN MKTP 1234", true],
      ["caf[eé]\\s+\\w+", "CAFÉ\u00a0NOIR", true],
      ["shell (oil|gas)?\\s*\\d+", "SHELL OIL 0042", true],
      ["(?<shop>oak) books", "Oak Books", true],
      ["[^a-z]+$", "abc 12!", true],
      ["(\\w+ ){3}x", "one two three x", true],
    ] as const) {
      assert.equal(matches(pattern, text), expected, pattern);
      assert.equal(new RegExp(pattern, "i").test(text), expected, `${pattern} in the browser's engine`);
    }
    assert.equal(matches("NETFLIX", "netflix", true), false);
  });

  test("no pattern can hold the app up", () => {
    const text = "a".repeat(5_000);
    const started = performance.now();
    for (const pattern of ["((\\w+ ?))+!", "(\\w|\\d|[a-z])*!", "(a+)+$b", "(.*)*!", ".*.*.*.*.*.*!", "(a|aa)+!", "(\\w+\\s?)+x!"]) assert.equal(matches(pattern, text), false, pattern);
    assert.ok(performance.now() - started < 1_500);
  });

  test("what can't be used says so in plain words, and a rule saved with it matches nothing", () => {
    assert.match(regexProblem("(\\w)\\1") ?? "", /Backreferences/);
    for (const pattern of ["amazon(?!.*prime)", "(?<=x)y", "(?=x)"]) assert.match(regexProblem(pattern) ?? "", /Lookaheads/);
    for (const pattern of ["(open", "[a-", "a{5,2}", "*x"]) assert.match(regexProblem(pattern) ?? "", /mistake/);
    assert.match(regexProblem("x".repeat(MAX_REGEX_LENGTH + 1)) ?? "", /under 200/);
    assert.equal(regexProblem("^(NETFLIX|HULU)"), null);
    assert.equal(regexTest("amazon(?!.*prime)", false), null);
  });
});
