import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AccountClass } from "@/lib/db/schema/enums";
import { detectFee, FEE_SQL_PREFILTER, feeSummary, feeTagChoice, isFeeTag, isHomeLoan, type FeeInput, type FeeItem } from "./fees";

const row = (description: string, amountCents: number, accountClass: AccountClass = "checking", extra: Partial<FeeInput> = {}): FeeInput => ({
  description,
  payee: description,
  amountCents,
  accountClass,
  homeLoan: false,
  providerCategory: null,
  tags: [],
  ...extra,
});
const kindOf = (i: FeeInput) => {
  const m = detectFee(i);
  return m ? `${m.kind}${m.reversal ? " back" : ""}${m.homeLoan ? " home" : ""}` : null;
};
const prefilter = new RegExp(FEE_SQL_PREFILTER, "i");

describe("fees: wording that is a fee", () => {
  const cases: [FeeInput, string][] = [
    [row("MONTHLY SERVICE FEE", -1200), "account"],
    [row("SERVICE CHARGE PERIOD ENDING 11/30", -500), "account"],
    [row("ANNUAL MEMBERSHIP FEE", -69500, "credit_card"), "account"],
    [row("CASH ADVANCE FEE", -1000, "credit_card"), "account"],
    [row("WIRE TRANSFER FEE", -2500), "account"],
    [row("NON-CHASE ATM FEE-WITH", -300), "atm"],
    [row("ATM SURCHARGE", -350), "atm"],
    [row("FOREIGN ATM FEE", -500), "atm"],
    [row("FOREIGN TRANSACTION FEE", -112, "credit_card"), "foreign"],
    [row("FOREIGN EXCH RT ADJ FEE", -27, "credit_card"), "foreign"],
    [row("INTL TRANSACTION FEE", -90, "credit_card"), "foreign"],
    [row("INTEREST CHARGE ON PURCHASES", -4127, "credit_card"), "interest"],
    [row("PURCHASE INTEREST CHARGE", -1500, "credit_card"), "interest"],
    [row("INTEREST", -812, "credit_card"), "interest"],
    [row("LATE FEE", -4000, "credit_card"), "late"],
    [row("LATE PAYMENT FEE", -3000, "credit_card"), "late"],
    [row("COMCAST LATE FEE", -1000), "late"],
    [row("OVERDRAFT FEE FOR A $45.00 ITEM", -3500), "overdraft"],
    [row("NSF FEE", -3500), "overdraft"],
    [row("INSUFFICIENT FUNDS FEE", -3400), "overdraft"],
    [row("RETURNED ITEM FEE", -3500), "overdraft"],
  ];
  for (const [input, want] of cases) {
    it(`${input.description} → ${want}`, () => {
      assert.equal(kindOf(input), want);
      // The SQL pre-filter never drops a row the wording finds.
      assert.ok(prefilter.test(input.description), "pre-filter");
    });
  }

  it("a home loan's interest is listed apart, its late fee isn't", () => {
    assert.equal(kindOf(row("INTEREST CHARGE", -120000, "loan", { homeLoan: true })), "interest home");
    assert.equal(kindOf(row("LATE CHARGE", -9000, "loan", { homeLoan: true })), "late");
    assert.equal(kindOf(row("INTEREST CHARGE", -2500, "loan")), "interest");
  });

  it("a fee given back counts down, and needs words that say so", () => {
    assert.equal(kindOf(row("ATM FEE REBATE", 300)), "atm back");
    assert.equal(kindOf(row("LATE FEE REVERSAL", 4000, "credit_card")), "late back");
    assert.equal(kindOf(row("OVERDRAFT FEE REFUND", 3500)), "overdraft back");
    assert.equal(kindOf(row("INTEREST CHARGE CREDIT", 1500, "credit_card")), "interest back");
    assert.equal(kindOf(row("LATE FEE", 4000, "credit_card")), null);
  });
});

describe("fees: wording that isn't", () => {
  const cases = [
    row("SQ *BLUE BOTTLE COFFEE 4421 OAKLAND CA", -456, "credit_card"),
    row("PLANET FITNESS CLUB FEES", -4200),
    row("PLANET FITNESS ANNUAL FEE", -4900, "credit_card"),
    row("COSTCO MEMBERSHIP FEE", -6500, "credit_card"),
    row("TICKETMASTER SERVICE FEE", -1250, "credit_card"),
    row("ATM WITHDRAWAL 1200 SOLANO AVE ALBANY CA", -5560),
    row("OVERDRAFT PROTECTION TRANSFER FROM SAVINGS", -10000),
    row("DEPOSITED ITEM RETURNED NSF", -25000),
    row("HILTON LATE CHECKOUT FEE", -5000, "credit_card"),
    row("INTEREST PAYMENT", 7740, "savings"),
    row("INTEREST", 1200, "loan"),
    row("INTEREST", -500),
    row("CHOCOLATE SHOP", -1800),
    row("LATE FEE", 0, "credit_card"),
  ];
  for (const input of cases) {
    it(`${input.description} (${input.amountCents}) → none`, () => assert.equal(kindOf(input), null));
  }
});

describe("fees: tags and the bank's category", () => {
  it("a tag decides first, the last one winning", () => {
    assert.equal(kindOf(row("LATE FEE", -4000, "credit_card", { tags: ["fee:none"] })), null);
    assert.equal(kindOf(row("CORNER STORE", -250, "checking", { tags: ["fee:atm"] })), "atm");
    assert.equal(feeTagChoice(["fee:atm", "trip", "fee:none"]), "none");
    assert.equal(feeTagChoice(["fee:nonsense"]), null);
    assert.equal(detectFee(row("CORNER STORE", -250, "checking", { tags: ["Fee:ATM"] }))?.by, "tag");
    assert.ok(isFeeTag(" FEE:none") && !isFeeTag("feet"));
  });

  it("Plaid's bank-fee categories count when the wording says nothing", () => {
    const m = detectFee(row("CHASE OD 12/03", -3400, "checking", { providerCategory: "BANK_FEES_OVERDRAFT_FEES" }));
    assert.deepEqual(m && [m.kind, m.by], ["overdraft", "bank"]);
    assert.equal(kindOf(row("ODDS AND ENDS", -900, "checking", { providerCategory: "BANK_FEES_OTHER_BANK_FEES" })), "account");
    assert.equal(kindOf(row("SOMETHING", -900, "checking", { providerCategory: "FOOD_AND_DRINK_COFFEE" })), null);
    // Wording wins over the category.
    assert.equal(detectFee(row("LATE FEE", -4000, "credit_card", { providerCategory: "BANK_FEES_OTHER_BANK_FEES" }))?.kind, "late");
  });
});

describe("fees: home loans", () => {
  const loan = (name: string, subtype: string | null, metadata: unknown = {}) => ({ accountClass: "loan" as const, subtype, name, metadata });
  it("a mortgage or a home equity line, by its terms or its name", () => {
    assert.equal(isHomeLoan(loan("Home Mortgage", "mortgage")), true);
    assert.equal(isHomeLoan(loan("HELOC 1234", null)), true);
    assert.equal(isHomeLoan(loan("Personal line of credit", null)), false);
    assert.equal(isHomeLoan(loan("Car loan", "auto")), false);
    assert.equal(isHomeLoan(loan("Loan 1234", null, { debt: { kind: "mortgage", aprMilli: 6875, paymentCents: 200000 } })), true);
    assert.equal(isHomeLoan({ accountClass: "credit_card", subtype: null, name: "Mortgage rewards card", metadata: {} }), false);
  });
});

describe("fees: the summary", () => {
  const item = (date: string, amountCents: number, kind: FeeItem["kind"], extra: Partial<FeeItem> = {}): FeeItem => ({
    transactionId: `${date}${amountCents}`,
    date,
    accountId: "a",
    payee: "x",
    amountCents,
    kind,
    homeLoan: false,
    reversal: amountCents > 0,
    by: "wording",
    ...extra,
  });
  it("adds charges, takes off what came back, and keeps a home loan's interest apart", () => {
    // Worked out by hand: $35 + $35 overdraft − $35 refunded = $35; $3 ATM; $41.27 interest; mortgage $1,339.21 apart.
    const s = feeSummary(
      [
        item("2026-10-03", -3500, "overdraft"),
        item("2026-10-20", -3500, "overdraft"),
        item("2026-10-22", 3500, "overdraft"),
        item("2026-11-02", -300, "atm", { accountId: "b" }),
        item("2026-11-15", -4127, "interest"),
        item("2026-11-01", -120000, "interest", { homeLoan: true, accountId: "m" }),
      ],
      ["2026-10", "2026-11"],
    );
    assert.equal(s.totalCents, 7927);
    assert.deepEqual(s.byMonth, [3500, 4427]);
    assert.deepEqual(
      s.byKind.map((k) => [k.kind, k.costCents, k.charges, k.reversals]),
      [
        ["interest", 4127, 1, 0],
        ["overdraft", 3500, 2, 1],
        ["atm", 300, 1, 0],
      ],
    );
    assert.deepEqual(s.homeLoan, { costCents: 120000, count: 1, byMonth: [0, 120000] });
    assert.deepEqual(
      s.byAccount.map((a) => [a.accountId, a.costCents]),
      [
        ["a", 7627],
        ["b", 300],
      ],
    );
    assert.equal(s.count, 5);
  });
});
