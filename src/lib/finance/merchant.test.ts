import assert from "node:assert/strict";
import { test } from "node:test";
import { isGenericMerchantKey, normalizeMerchant, withoutAccentedLetters } from "@/lib/finance/merchant";
import { readAgain } from "@/lib/finance/merchant-backfill";

// merchant_key is stored on transactions and keys merchant_memory: a change here changes keys for new rows
// only and needs a backfill (CLAUDE.md §3). These pin today's output so such a change is deliberate.
const CASES: [raw: string, display: string, key: string][] = [
  ["SQ *BLUE BOTTLE COFFEE 4421 OAKLAND CA", "Blue Bottle Coffee", "blue bottle coffee"],
  ["AMAZON.COM*2K4LP0QX3 AMZN.COM/BILL WA", "Amazon", "amazon"],
  ["POS DEBIT 0412 TRADER JOE'S #552 BERKELEY CA", "Trader Joe's", "trader joes"],
  ["ONLINE TRANSFER FROM CHECKING XXXXXX4410", "Transfer From Checking", "transfer from checking"],
  ["PAYMENT RECEIVED - THANK YOU", "Payment Received - Thank You", "payment received thank you"],
  ["SAFEWAY #1234 SAN FRANCISCO CA 94103", "Safeway", "safeway"],
  ["UBER *TRIP HELP.UBER.COM CA", "Uber Trip", "uber trip"],
  ["NETFLIX.COM LOS GATOS CA", "Netflix", "netflix"],
  ["TST* TARTINE BAKERY SAN FRANCISCO CA", "Tartine Bakery", "tartine bakery"],
  ["COSTCO WHSE #0123 MOUNTAIN VIEW CA", "Costco Whse", "costco whse"],
  ["SHELL OIL 57444 PALO ALTO CA", "Shell Oil", "shell oil"],
  ["CHEVRON 0091234 NEW YORK NY", "Chevron", "chevron"],
  ["CHECK 1042", "Check 1042", "check"],
  ["Check Paid #0123", "Check 123", "check paid"],
  // Letters of any alphabet; the key goes without accents, since one bank prints them and another doesn't.
  ["Bäckerei Müller", "Bäckerei Müller", "backerei muller"],
  ["PEÑA'S GRILL #12 OAKLAND CA", "Peña's Grill", "penas grill"],
  ["Ñandú", "Ñandú", "nandu"],
  ["CAFÉ DE FLORE", "Café De Flore", "cafe de flore"],
  ["CAFE\u0301 DE FLORE", "Café De Flore", "cafe de flore"],
  ["Ærø Færge", "Ærø Færge", "ærø færge"],
  ["POSÉIDON MARKT", "Poséidon Markt", "poseidon markt"],
  ["МАГАЗИН 24", "Магазин 24", "магазин 24"],
  ["すし 太郎", "すし 太郎", "すし 太郎"],
];

for (const [raw, display, key] of CASES) {
  test(`normalizeMerchant: ${raw}`, () => {
    assert.deepEqual(normalizeMerchant(raw), { key, display });
  });
}

test("normalizeMerchant: what has no other letters reads as it always did", () => {
  const words = ["SQ *", "POS DEBIT", "ACME", "O'BRIEN", "#552", "CA", "94103", "XXXX1234", "12/18", "&", "-", ".COM", "SAN", "DIEGO", "TX", "A1B2C3D4", "visa", "(x)", "_", "*REF99999"];
  for (let i = 0; i < 4000; i++) {
    const raw = Array.from({ length: 1 + (i % 6) }, (_, k) => words[(i * 7 + k * k * 13 + ((i >> 3) * k)) % words.length]).join(i % 5 ? " " : "");
    assert.deepEqual(normalizeMerchant(raw), withoutAccentedLetters(raw), raw);
    assert.deepEqual(normalizeMerchant("x", raw), withoutAccentedLetters("x", raw), raw);
  }
});

test("a name an older version stored without its accents is read again, one somebody typed stays", () => {
  const row = (raw_description: string, payee: string, merchant_key: string, given: string | null = null) => {
    const now = readAgain({ raw_description, payee, merchant_key, given });
    return now && { key: now.key, payee: now.payee };
  };
  assert.deepEqual(row("Bäckerei Müller", "Bckerei Mller", "bckerei mller"), { key: "backerei muller", payee: "Bäckerei Müller" });
  assert.deepEqual(row("Bäckerei Müller", "The bakery", "bckerei mller"), { key: "backerei muller", payee: "The bakery" });
  assert.deepEqual(row("CARD 0042 XX", "Café de Flore", "caf de flore"), { key: "cafe de flore", payee: "Café de Flore" }, "the bank's own name for it");
  assert.equal(row("Bäckerei Müller", "Bäckerei Müller", "backerei muller"), null, "read already");
  assert.equal(row("Bäckerei Müller", "Bckerei Mller", "something else"), null);
  assert.equal(row("Safeway – 12", "Safeway 12", "safeway 12"), null, "a sign, no letter");
});

test("normalizeMerchant: the same merchant gets the same key however it is printed", () => {
  assert.equal(normalizeMerchant("SAFEWAY #1234 SAN FRANCISCO CA 94103").key, normalizeMerchant("SAFEWAY #0987 OAKLAND CA").key);
});

test("isGenericMerchantKey: how money moved is not a merchant", () => {
  for (const raw of [
    "CHECK 1024", "CHECK #1025", "Check 99", "CHECK PAID 1024", "CHECK NUMBER 1026", "SHARE DRAFT 1027", "DEPOSIT", "MOBILE DEPOSIT", "MOBILE CHECK DEPOSIT",
    "COUNTER CHECK", "WITHDRAWAL", "TELLER WITHDRAWAL", "ACH CREDIT", "DEBIT CARD PURCHASE", "***", "",
  ]) {
    assert.ok(isGenericMerchantKey(normalizeMerchant(raw).key), raw);
  }
  // The same names as a bank's own clean payee keep their numbers.
  assert.ok(isGenericMerchantKey(normalizeMerchant("x", "Check Paid #1024").key));
});

test("isGenericMerchantKey: anything that says who or what stays a merchant", () => {
  for (const raw of [
    "CHECK 1024 JANE SAMPLE", "CHECKERS DRIVE IN 0042", "CHECK INTO CASH", "ACME PAYROLL DIRECT DEPOSIT", "CASH DEPOSIT", "WITHDRAWAL ATM 0042",
    "CREDIT KARMA", "INTEREST PAID", "PAYMENT THANK YOU", "BRANCH", "76", "7-ELEVEN 2391", "DRAFT HOUSE", "WEB SERVICES INC", "TRANSFER FROM CHECKING",
  ]) {
    assert.ok(!isGenericMerchantKey(normalizeMerchant(raw).key), `${raw} -> ${normalizeMerchant(raw).key}`);
  }
});
