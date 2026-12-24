import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalizeTicker, quoteSymbol, sortUnpriced } from "@/lib/market/symbols";

describe("quoteSymbol", () => {
  test("a share class is one symbol however a broker writes it", () => {
    for (const t of ["BRKB", "BRK.B", "BRK-B", " brkb "]) assert.equal(quoteSymbol(t, "equity"), "BRK-B", t);
    for (const [t, want] of [["BRKA", "BRK-A"], ["BFB", "BF-B"], ["BF.A", "BF-A"], ["LENB", "LEN-B"], ["HEIA", "HEI-A"], ["UHALB", "UHAL-B"], ["MKCV", "MKC-V"]]) {
      assert.equal(quoteSymbol(t, "equity"), want);
    }
    // What a feed calls the holding doesn't matter, unless it is a coin.
    assert.equal(quoteSymbol("BRKB", "other"), "BRK-B");
    assert.equal(quoteSymbol("BRKB", null), "BRK-B");
  });

  test("other tickers ending in a letter that could be a class stay as they are", () => {
    for (const t of ["NVDA", "META", "TSLA", "VTSAX", "FUBO", "ABNB", "EBAY", "WLYB", "BHA", "B", "BRK"]) assert.equal(quoteSymbol(t, "equity"), t, t);
  });

  test("exchange suffixes stay, and a ticker that can't be one has no symbol", () => {
    for (const t of ["SHOP.TO", "VOD.L", "RY.TO"]) assert.equal(quoteSymbol(t, "equity"), t);
    for (const t of [null, undefined, "", "  ", "NOT A TICKER", "$CASH"]) assert.equal(quoteSymbol(t, "equity"), null);
    assert.equal(normalizeTicker(" vti "), "VTI");
  });

  test("coins trade in dollars, under Yahoo's own symbol when it has one", () => {
    assert.equal(quoteSymbol("BTC", "crypto"), "BTC-USD");
    assert.equal(quoteSymbol("BTC-USD", "crypto"), "BTC-USD");
    assert.equal(quoteSymbol("BTC-USD", "other"), "BTC-USD");
    assert.equal(quoteSymbol("UNI", "crypto"), "UNI7083-USD");
    assert.equal(quoteSymbol("UNI-USD", null), "UNI7083-USD");
    assert.equal(quoteSymbol("MATIC", "crypto"), "POL28321-USD");
    // The same letters as a stock are the stock.
    assert.equal(quoteSymbol("UNI", "equity"), "UNI");
    // A coin that happens to be spelled like a share class is still the coin.
    assert.equal(quoteSymbol("BFA", "crypto"), "BFA-USD");
  });
});

describe("sortUnpriced", () => {
  const run = { pricedBefore: new Set(["VTI", "AAPL"]), unanswered: new Set(["MSFT"]), yahooWorks: true };

  test("a code Yahoo answered about and never priced isn't listed there; the rest failed", () => {
    assert.deepEqual(sortUnpriced(["PLAN1", "VTI", "MSFT", "SWEEP"], run), { failed: ["VTI", "MSFT"], notListed: ["PLAN1", "SWEEP"] });
  });

  test("a run in which Yahoo priced nothing says nothing about any code", () => {
    assert.deepEqual(sortUnpriced(["PLAN1", "VTI"], { ...run, yahooWorks: false }), { failed: ["PLAN1", "VTI"], notListed: [] });
  });

  test("nothing missing, nothing to say", () => {
    assert.deepEqual(sortUnpriced([], run), { failed: [], notListed: [] });
  });
});
