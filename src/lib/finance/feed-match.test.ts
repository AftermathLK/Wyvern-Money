import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { differentNames, matchPending, matchTransactions, namePair, reportOf, sameReport, type MatchItem, type PendingHints } from "./feed-match";
import { normalizeMerchant } from "./merchant";

const key = (raw: string) => normalizeMerchant(raw).key;
const tx = (id: string, date: string, dollars: number, name: string): MatchItem & { id: string } => ({ id, date, amountCents: dollars * 100, merchantKey: name });
const match = (incoming: MatchItem[], rows: (MatchItem & { id: string })[], known?: Set<string>) => {
  const r = matchTransactions(incoming, rows, known);
  return { pairs: [...r.matches].sort((a, b) => a[0] - b[0]).map(([i, id]) => `${i}:${id}`), otherName: r.otherName, apart: r.apart };
};

describe("differentNames", () => {
  it("is sure only of two names that share nothing", () => {
    for (const [a, b] of [["example books", "shell oil"], ["wm supercenter", "walmart"], ["netflix", "comcast xfinity"]]) assert.equal(differentNames(a, b), true, `${a} / ${b}`);
  });

  it("lets one merchant's spellings be", () => {
    for (const [a, b] of [
      ["blue bottle coffee", "bluebottle"],
      ["mcdonalds", "mcdonald restaurant"],
      ["comcast xfinity", "xfinity"],
      ["the home depot", "home depot"],
      [key("SQ *BLUE BOTTLE COFFEE 4421 OAKLAND CA"), "blue bottle"],
    ])
      assert.equal(differentNames(a, b), false, `${a} / ${b}`);
  });

  it("knows a payment, a check or no name at all says nothing about who", () => {
    for (const [a, b] of [["payment thank you", "example bank autopay"], ["check", "shell oil"], ["ach deposit", "example payroll"], ["", "shell oil"], [null, "shell oil"], ["unknown", "shell oil"]] as const)
      assert.equal(differentNames(a, b), false, `${a} / ${b}`);
  });
});

describe("matchTransactions", () => {
  it("keeps two purchases of the same amount when each feed missed one", () => {
    assert.deepEqual(match([tx("", "2026-03-02", -30, "shell oil")], [tx("book", "2026-03-01", -30, "example books")]), { pairs: [], otherName: 0, apart: 1 });
  });

  it("matches other names on the same day, a posted or an authorized one, and says so", () => {
    const incoming = { ...tx("", "2026-03-03", -30, "wm supercenter"), authorizedDate: "2026-03-01" };
    assert.deepEqual(match([incoming], [tx("w", "2026-03-01", -30, "walmart")]), { pairs: ["0:w"], otherName: 1, apart: 0 });
  });

  it("matches them days apart once the two names belong together", () => {
    const row = [tx("w", "2026-03-01", -30, "walmart")];
    const incoming = [tx("", "2026-03-03", -30, "wm supercenter")];
    assert.deepEqual(match(incoming, row, new Set([namePair("wm supercenter", "walmart")])).pairs, ["0:w"], "known from before");
    assert.deepEqual(match(incoming, row, new Set([namePair("walmart", "wm supercenter")])).pairs, [], "the feed's own name comes first");
    // Seen together on another day of the same files, or left over like this twice.
    assert.deepEqual(match([...incoming, tx("", "2026-04-01", -12, "wm supercenter")], [...row, tx("w2", "2026-04-01", -12, "walmart")]).pairs, ["0:w", "1:w2"]);
    assert.deepEqual(match([...incoming, tx("", "2026-04-03", -12, "wm supercenter")], [...row, tx("w2", "2026-04-01", -12, "walmart")]).pairs, ["0:w", "1:w2"]);
    // Twice at one price may be two habits: a pass and a coffee that cost the same.
    assert.deepEqual(match([...incoming, tx("", "2026-04-03", -30, "wm supercenter")], [...row, tx("w2", "2026-04-01", -30, "walmart")]), { pairs: [], otherName: 0, apart: 2 });
  });

  it("gives a row to its own name first, however near another one is", () => {
    const rows = [tx("shell", "2026-03-04", -30, "shell oil")];
    assert.deepEqual(match([tx("", "2026-03-04", -30, "example books"), tx("", "2026-03-02", -30, "shell")], rows).pairs, ["1:shell"]);
  });

  it("matches as before: the closest first, three days at most, the same amount and sign, each row once", () => {
    const rows = [tx("a", "2026-03-01", -30, "shell oil"), tx("b", "2026-03-03", -30, "shell oil")];
    assert.deepEqual(match([tx("", "2026-03-03", -30, "shell oil"), tx("", "2026-03-02", -30, "shell oil")], rows).pairs, ["0:b", "1:a"]);
    assert.deepEqual(match([tx("", "2026-03-07", -30, "shell oil"), tx("", "2026-03-03", 30, "shell oil"), tx("", "2026-03-03", -31, "shell oil")], rows).pairs, []);
  });
});

describe("matchPending", () => {
  const listed = (date: string, dollars: number, name: string, pending = false) => ({ date, amountCents: dollars * 100, merchantKey: name, pending });
  const became = (gone: (MatchItem & { id: string })[], rows: (ReturnType<typeof listed> & { authorizedDate?: string })[], hints?: PendingHints) =>
    [...matchPending(gone, rows, hints)].sort((a, b) => a[0] - b[0]).map(([i, id]) => `${id}>${i}`);

  it("finds the posted row by its amount, up to ten days on, never by another's name", () => {
    const gone = [tx("a", "2026-03-06", -30, "shell oil")];
    assert.deepEqual(became(gone, [listed("2026-03-10", -30, "shell oil")]), ["a>0"], "a long weekend");
    assert.deepEqual(became(gone, [listed("2026-03-16", -30, "shell")]), ["a>0"]);
    assert.deepEqual(became(gone, [listed("2026-03-17", -30, "shell oil")]), []);
    assert.deepEqual(became(gone, [listed("2026-03-04", -30, "shell oil")]), [], "posted before it was made");
    assert.deepEqual(became(gone, [listed("2026-03-06", -30, "example books")]), []);
    assert.deepEqual(became(gone, [listed("2026-03-06", 30, "shell oil")]), []);
  });

  it("each once, the closest day first, a posted row before one that is pending again", () => {
    const gone = [tx("a", "2026-03-02", -5, "cafe"), tx("b", "2026-03-03", -5, "cafe")];
    assert.deepEqual(became(gone, [listed("2026-03-03", -5, "cafe"), listed("2026-03-04", -5, "cafe")]), ["a>0", "b>1"], "the earlier one is the earlier row");
    assert.deepEqual(became([gone[0]], [listed("2026-03-02", -5, "cafe", true), listed("2026-03-04", -5, "cafe")]), ["a>1"]);
    assert.deepEqual(became([gone[0]], [listed("2026-03-02", -5, "cafe", true)]), ["a>0"], "a feed that gives a pending charge a new id each day");
    assert.deepEqual(became([gone[0]], [listed("2026-03-02", -5, "cafe")], { could: () => false }), [], "a row that was here before it");
    const twice = [listed("2026-03-02", -5, "cafe"), listed("2026-03-02", -5, "cafe")];
    assert.deepEqual(became([gone[0]], twice, { before: new Set([0]) }), ["a>1"], "the one that came as it went");
  });

  it("follows a tip or a fuel hold to the merchant's likeliest posted row", () => {
    const gone = [tx("a", "2026-03-02", -50, "corner bistro"), tx("p", "2026-03-02", -1, "shell oil")];
    assert.deepEqual(became(gone, [listed("2026-03-04", -60, "corner bistro"), listed("2026-03-03", -45, "shell oil")]), ["a>0", "p>1"]);
    assert.deepEqual(became([gone[0]], [listed("2026-03-04", -60, "corner bistro"), listed("2026-03-04", -62, "corner bistro")]), ["a>0"], "the closest amount");
    assert.deepEqual(became([gone[0]], [listed("2026-03-04", -49, "corner bistro"), listed("2026-03-04", -62, "corner bistro")]), ["a>1"], "a tip adds");
    assert.deepEqual(became([gone[0]], [listed("2026-03-04", -60, "corner bistro", true)]), [], "another charge");
    assert.deepEqual(became([tx("c", "2026-03-02", -50, "check")], [listed("2026-03-04", -60, "check")]), [], "no name at all");
  });

  it("tells several visits to one shop apart by their days, then by what a tip makes of each", () => {
    const on = (day: string, t: MatchItem & { id: string }) => ({ ...t, authorizedDate: day });
    const gone = [tx("a", "2026-03-02", -5, "cafe"), tx("b", "2026-03-02", -7, "cafe")];
    assert.deepEqual(became(gone, [listed("2026-03-04", -8, "cafe"), listed("2026-03-04", -6, "cafe")]), ["b>0", "a>1"]);
    const rows = [{ ...listed("2026-03-04", -9, "cafe"), authorizedDate: "2026-03-01" }, { ...listed("2026-03-04", -12, "cafe"), authorizedDate: "2026-03-02" }];
    assert.deepEqual(became([on("2026-03-02", gone[1])], rows), ["b>1"], "made on its day");
    // What another feed has at that amount, made on another day, is no answer; on the same day it may be.
    assert.deepEqual(became([on("2026-03-02", gone[1])], [{ ...rows[0], authorizedDate: "2026-03-04" }], { elsewhere: new Set([0]) }), []);
    assert.deepEqual(became([on("2026-03-02", gone[1])], [rows[1]], { elsewhere: new Set([0]) }), ["b>0"]);
  });
});

describe("reports", () => {
  it("keeps the feed's own words, the amount in the stored sign", () => {
    const said = reportOf({ date: "2026-03-02", description: "SHELL OIL 12345678 OAKLAND CA", pending: false }, -3000, "USD");
    assert.deepEqual(said, { date: "2026-03-02", authorizedDate: null, amountCents: -3000, currency: "USD", description: "SHELL OIL 12345678 OAKLAND CA", payee: "Shell Oil", merchantKey: "shell oil", pending: false });
    // Read back from the database the keys come in another order.
    assert.equal(sameReport(said, Object.fromEntries(Object.entries(said).reverse()) as unknown as typeof said), true);
    assert.equal(sameReport(said, { ...said, pending: true }), false);
    assert.equal(sameReport(null, said), false);
  });
});
