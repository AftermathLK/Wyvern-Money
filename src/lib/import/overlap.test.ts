import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findCrossFileDuplicates, rowOccurrences, separateStatements, type OverlapRow } from "@/lib/import/overlap";

const A = "acc-a";
const B = "acc-b";
const r = (accountId: string, date: string, amountCents: number, description: string): OverlapRow => ({ accountId, date, amountCents, description });

// A Jan–Feb and a Feb–Mar statement of one card overlap in February.
const jan = [r(A, "2026-01-05", -500, "COFFEE"), r(A, "2026-02-03", -500, "COFFEE"), r(A, "2026-02-03", -500, "COFFEE"), r(A, "2026-02-10", -2000, "GROCER"), r(A, "2026-02-28", -999, "BOOKS")];
const feb = [r(A, "2026-02-03", -500, "Coffee "), r(A, "2026-02-03", -500, "COFFEE"), r(A, "2026-02-11", -2000, "GROCER #12"), r(A, "2026-03-02", -999, "BOOKS"), r(A, "2026-03-05", -700, "LUNCH")];

test("overlapping statements: exact twins, near twins, and rows outside the overlap", () => {
  const res = findCrossFileDuplicates([jan, feb]);
  assert.ok(res[0].every((m) => m === null), "the first file is never a duplicate");
  assert.ok(res[1][0]?.exact && res[1][1]?.exact, "both coffees match (case and spaces ignored)");
  assert.notEqual(res[1][0]!.row, res[1][1]!.row, "each earlier coffee is used once");
  assert.ok(res[1][2] && !res[1][2].exact && res[1][2].row === 3, "grocer a day later with other text: a near match");
  assert.equal(res[1][3], null, "Mar 2 is past the Jan file's last day: new");
  assert.equal(res[1][4], null, "lunch is new");
});

test("a third copy of the overlap only matches what is left", () => {
  const third = [r(A, "2026-02-03", -500, "COFFEE"), r(A, "2026-02-03", -500, "COFFEE"), r(A, "2026-02-03", -500, "COFFEE")];
  const res = findCrossFileDuplicates([jan, feb, third]);
  assert.ok(res[2][0] && res[2][1], "two of three coffees match earlier files");
  assert.equal(res[2][2], null, "the third is new");
});

test("other accounts, other amounts and same-file repeats never match", () => {
  const other = [r(B, "2026-02-03", -500, "COFFEE"), r(A, "2026-02-03", -501, "COFFEE")];
  assert.ok(findCrossFileDuplicates([jan, other])[1].every((m) => m === null));
  const same = [r(A, "2026-02-03", -500, "X"), r(A, "2026-02-03", -500, "X")];
  assert.ok(findCrossFileDuplicates([same])[0].every((m) => m === null), "repeats inside one file are the server's job");
});

describe("consecutive PDF statements of one card", () => {
  // Aug statement closes Aug 20; a $4.00 coffee bought Aug 19 posted Aug 21 and is printed on the Sep
  // statement, beside a $4.00 coffee on Aug 18 that the Aug statement lists.
  const aug = [r(A, "2026-08-10", -2000, "GROCER"), r(A, "2026-08-18", -400, "COFFEE"), r(A, "2026-08-20", -3000, "GAS")];
  const sep = [r(A, "2026-08-19", -400, "COFFEE"), r(A, "2026-09-12", -800, "LUNCH")];

  test("without closing dates the late coffee looks like a duplicate", () => {
    assert.ok(findCrossFileDuplicates([aug, sep])[1][0]);
  });

  test("two statements closing a month apart never share a row", () => {
    const res = findCrossFileDuplicates([aug, sep], { closings: ["2026-08-20", "2026-09-20"] });
    assert.ok(res[1].every((m) => m === null));
  });

  test("two copies of one statement still match", () => {
    const res = findCrossFileDuplicates([aug, aug], { closings: ["2026-08-20", "2026-08-20"] });
    assert.ok(res[1].every((m) => m?.exact));
  });

  test("separate means closings more than a week apart, both known", () => {
    assert.equal(separateStatements("2026-08-20", "2026-09-20"), true);
    assert.equal(separateStatements("2026-08-18", "2026-08-20"), false, "an older import's newest row stands in for its closing");
    assert.equal(separateStatements(null, "2026-09-20"), false);
    assert.equal(separateStatements("2026-08-20", undefined), false);
  });
});

describe("row occurrences", () => {
  const idFor = (fp: string, n: number) => `${fp}|${n}`;

  test("repeats inside a file count up", () => {
    assert.deepEqual(
      rowOccurrences(["a", "b", "a", "a"], idFor, () => false),
      [1, 1, 2, 3],
    );
  });

  test("a second identical purchase in a later, overlapping export gets a number of its own", () => {
    // The ledger as the ids it holds; `review` = the ids the check compared the file with.
    const ledger = new Set<string>();
    const send = (rows: string[], review: Iterable<string>) => {
      const known = new Set(review);
      const ids = rowOccurrences(rows, idFor, (id) => known.has(id)).map((n, i) => idFor(rows[i], n));
      const added = ids.filter((id) => !ledger.has(id));
      added.forEach((id) => ledger.add(id));
      return added;
    };
    assert.deepEqual(send(["fare"], []), ["fare|1"], "the first export has one fare that day");
    const review = [...ledger];
    assert.deepEqual(send(["fare"], review), ["fare|2"], "the next has two: one is left out as a duplicate, one is new");
    assert.deepEqual(send(["fare"], review), [], "the same review sent twice adds nothing");
    assert.deepEqual(send(["fare", "fare"], ledger), ["fare|3", "fare|4"], "duplicates ticked anyway are added");
  });

  test("a row that appeared after the check still stops a second copy", () => {
    // Another person imported the same file between this one's check and commit: not in what it was compared with.
    const ledger = new Set(["fare|1"]);
    const [n] = rowOccurrences(["fare"], idFor, () => false);
    assert.ok(ledger.has(idFor("fare", n)));
  });

  test("an id a separate statement holds is skipped; one the same statement holds is kept", () => {
    // The Aug statement holds coffee|1; the Sep statement lists an identical coffee on the same day.
    const elsewhere = new Set(["coffee|1"]);
    const first = rowOccurrences(["coffee", "coffee"], idFor, (id) => elsewhere.has(id));
    assert.deepEqual(first, [2, 3]);
    // Importing Sep again: coffee|2 and coffee|3 belong to Sep itself, so the same ids come out (a no-op).
    assert.deepEqual(
      rowOccurrences(["coffee", "coffee"], idFor, (id) => elsewhere.has(id)),
      first,
    );
  });
});
