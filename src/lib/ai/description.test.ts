import assert from "node:assert/strict";
import { test } from "node:test";
import { forAi } from "./description";

test("an AI gets the bank's words without account, card, phone or reference numbers", () => {
  assert.equal(forAi("ONLINE TRANSFER TO SAV ...4821 REF #IB0G7ZXCV2", 160), "ONLINE TRANSFER TO SAV ...# REF #IB0G7ZXCV2");
  assert.equal(forAi("PAYMENT  5555-0000-1111-2222   THANK YOU 800-555-0199", 160), "PAYMENT # THANK YOU #");
  assert.equal(forAi("MOTEL 6 #0042 7-ELEVEN 24 HOUR", 160), "MOTEL 6 ## 7-ELEVEN 24 HOUR");
  assert.equal(forAi("CARD9876 COFFEE", 160), "CARD# COFFEE");
  assert.equal(forAi("A".repeat(300), 140).length, 140);
});
