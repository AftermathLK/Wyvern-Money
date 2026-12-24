import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RuleActions } from "@/lib/db/schema/types";
import type { DbOrTx } from "@/lib/db";
import { approveIntoMemory, categorize, learnFromUserEdit, type CategorizationContext } from "./categorize";
import { ruleActionsSchema, ruleEffect, ruleReaches, type RuleTarget } from "./rules";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

function ctx(...rules: { actions: RuleActions; stop?: boolean }[]): CategorizationContext {
  return {
    rules: rules.map((r, i) => ({
      id: `rule-${i}`,
      householdId: "h",
      scope: "family",
      ownerUserId: null,
      name: `Rule ${i}`,
      priority: i,
      isEnabled: true,
      conditions: { payee: { op: "contains", value: "costco" } },
      actions: r.actions,
      stopProcessing: r.stop ?? true,
      matchCount: 0,
      lastMatchedAt: null,
      createdByUserId: "u1",
      writtenByUserId: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })),
    memory: new Map(),
    accounts: new Map([["acct", { ownerUserId: "u1", shared: false }]]),
    shownOnShared: new Map(),
  };
}

const input = (amountCents: number) => ({ accountId: "acct", amountCents, description: "COSTCO WHSE #123" });
const percent: RuleActions = {
  split: {
    mode: "percent",
    parts: [
      { categoryId: A, bps: 7000 },
      { categoryId: B, bps: 3000 },
    ],
  },
};
const fixedGift: RuleActions = { split: { mode: "fixed", parts: [{ categoryId: A, cents: 5000 }], restCategoryId: C } };

describe("categorize with a split rule", () => {
  it("splits a new charge and counts it as categorized", () => {
    // $123.45 at 70/30: 8,641.5 and 3,703.5 → 8,641 and 3,703 (12,344), the cent to the first (equal remainders).
    const out = categorize(ctx({ actions: percent }), input(-12345));
    assert.deepEqual(out.split, [
      { categoryId: A, amountCents: -8642 },
      { categoryId: B, amountCents: -3703 },
    ]);
    assert.equal(out.categoryId, null);
    assert.equal(out.categorizedBy, "rule");
    assert.equal(out.needsReview, false);
  });

  it("puts a charge smaller than the fixed part in the rest's category, marked for review", () => {
    const out = categorize(ctx({ actions: fixedGift }), input(-3000));
    assert.equal(out.split, null);
    assert.equal(out.categoryId, C);
    assert.equal(out.needsReview, true);
  });

  it("lets a later rule's category replace the split, and a transfer drop it", () => {
    const recat = categorize(ctx({ actions: percent, stop: false }, { actions: { setCategoryId: C } }), input(-1000));
    assert.equal(recat.split, null);
    assert.equal(recat.categoryId, C);
    const transfer = categorize(ctx({ actions: percent, stop: false }, { actions: { setTransfer: true } }), input(-1000));
    assert.equal(transfer.split, null);
    assert.equal(transfer.isTransfer, true);
  });
});

describe("categorize with a rule that only renames", () => {
  it("keeps the rule's name and takes the category from memory", () => {
    const learned = (c: CategorizationContext) => {
      const key = categorize(c, input(-1000)).merchantKey!;
      c.memory.set(key, [{ ownerUserId: null, categoryId: A, cleanPayee: "Learned name", isConfirmed: true, confidence: 3 } as never]);
      return categorize(c, input(-1000));
    };
    const renamed = learned(ctx({ actions: { setPayee: "Rule name" } }));
    assert.equal(renamed.payee, "Rule name");
    assert.equal(renamed.categoryId, A);
    assert.equal(renamed.categorizedBy, "memory");
    assert.equal(learned(ctx({ actions: { addTags: ["x"] } })).payee, "Learned name");
  });
});

function target(over: Partial<RuleTarget>): RuleTarget {
  return {
    payee: "Costco",
    amountCents: -1000,
    categoryId: null,
    categorizedBy: "none",
    isTransfer: false,
    isExcluded: false,
    tags: [],
    needsReview: true,
    isSplit: false,
    splitParts: [],
    ...over,
  };
}

describe("review rules on new and existing rows", () => {
  it("honors a review-only action in both paths", () => {
    const review = { markReviewed: true };
    assert.equal(ruleEffect(target({}), review).needsReview, false);
    assert.equal(categorize(ctx({ actions: review }), input(-1000)).needsReview, false);
  });

  it("keeps an oversized fixed split flagged and respects stopProcessing", () => {
    const actions = { ...fixedGift, markReviewed: true };
    assert.equal(categorize(ctx({ actions }), input(-1000)).needsReview, true);
    const stopped = ctx({ actions: { addTags: ["first"] } }, { actions: { markReviewed: true } });
    assert.equal(categorize(stopped, input(-1000)).needsReview, true);
  });
});

describe("ruleEffect with a split rule", () => {
  const planned = [
    { categoryId: A, amountCents: -700 },
    { categoryId: B, amountCents: -300 },
  ];

  it("splits an existing row and settles its review", () => {
    assert.deepEqual(ruleEffect(target({ categoryId: C, categorizedBy: "memory" }), percent), {
      split: planned,
      categorizedBy: "rule",
      needsReview: false,
    });
  });

  it("changes nothing the second time", () => {
    const after = target({ isSplit: true, categorizedBy: "rule", needsReview: false, splitParts: planned });
    assert.deepEqual(ruleEffect(after, percent), {});
  });

  it("re-splits a row a rule split differently, but never a person's split or a transfer", () => {
    const old = [
      { categoryId: A, amountCents: -500 },
      { categoryId: B, amountCents: -500 },
    ];
    assert.deepEqual(ruleEffect(target({ isSplit: true, categorizedBy: "rule", needsReview: false, splitParts: old }), percent).split, planned);
    assert.deepEqual(ruleEffect(target({ isSplit: true, categorizedBy: "user", needsReview: false, splitParts: old }), percent), {});
    assert.deepEqual(ruleEffect(target({ isTransfer: true, needsReview: false }), percent), {});
  });

  it("flags a too-small charge once, and leaves it alone after", () => {
    const first = ruleEffect(target({ amountCents: -3000, needsReview: false }), fixedGift);
    assert.deepEqual(first, { categoryId: C, categorizedBy: "rule", needsReview: true });
    // A person looked and kept it: running again changes nothing.
    assert.deepEqual(ruleEffect(target({ amountCents: -3000, categoryId: C, categorizedBy: "rule", needsReview: false }), fixedGift), {});
  });
});

describe("ruleActionsSchema with a split", () => {
  it("accepts a split that adds up, and refuses one that doesn't", () => {
    assert.equal(ruleActionsSchema.safeParse(percent).success, true);
    const short = ruleActionsSchema.safeParse({ split: { mode: "percent", parts: [{ categoryId: A, bps: 6000 }, { categoryId: B, bps: 3000 }] } });
    assert.equal(short.success, false);
    assert.match(short.error!.issues[0].message, /100%/);
  });

  it("refuses a split with a category, a transfer, or one category twice", () => {
    assert.equal(ruleActionsSchema.safeParse({ ...percent, setCategoryId: C }).success, false);
    assert.equal(ruleActionsSchema.safeParse({ ...percent, setTransfer: true }).success, false);
    assert.equal(ruleActionsSchema.safeParse({ split: { mode: "fixed", parts: [{ categoryId: A, cents: 100 }], restCategoryId: A } }).success, false);
  });
});

describe("merchant memory and names that say no merchant", () => {
  const remembered = (merchantKey: string): CategorizationContext => ({
    rules: [],
    memory: new Map([
      [
        merchantKey,
        [
          {
            id: "m1",
            householdId: "h",
            ownerUserId: null,
            merchantKey,
            cleanPayee: "Landlord",
            categoryId: A,
            confidence: 5,
            isConfirmed: true,
            lastAppliedAt: null,
            source: "user",
            createdAt: new Date(0),
            updatedAt: new Date(0),
          },
        ],
      ],
    ]),
    accounts: new Map([["acct", { ownerUserId: "u1", shared: false }]]),
    shownOnShared: new Map(),
  });
  const row = (description: string) => ({ accountId: "acct", amountCents: -5000, description });

  it("doesn't file every check like the last ones", () => {
    const out = categorize(remembered("check"), row("CHECK 1026"));
    assert.deepEqual([out.categoryId, out.payee, out.needsReview, out.categorizedBy], [null, "Check 1026", true, "none"]);
    assert.equal(categorize(remembered("deposit"), row("DEPOSIT")).categoryId, null);
  });

  it("still applies to a check that names someone", () => {
    const out = categorize(remembered("check jane sample"), row("CHECK 1026 JANE SAMPLE"));
    assert.deepEqual([out.categoryId, out.needsReview], [A, false]);
  });

  it("learns nothing from them", async () => {
    const db = new Proxy({}, { get: () => assert.fail("the database was asked") }) as DbOrTx;
    const p = { householdId: "h", merchantKey: "check", categoryId: A, ownerUserId: null };
    await learnFromUserEdit(db, p);
    await approveIntoMemory(db, { ...p, source: "ai" });
  });
});

describe("where a rule runs", () => {
  const family = { scope: "family" as const, ownerUserId: null, createdByUserId: "ann", writtenByUserId: null };
  const on = (ownerUserId: string | null, shared: boolean) => ({ ownerUserId, shared });

  it("a family rule: every shared account, and the private ones of its author only", () => {
    assert.deepEqual([ruleReaches(family, on("ben", true)), ruleReaches(family, on("ann", false)), ruleReaches(family, on("ben", false))], [true, true, false]);
  });

  it("goes with whoever changed what it does", () => {
    const rewritten = { ...family, writtenByUserId: "ben" };
    assert.deepEqual([ruleReaches(rewritten, on("ann", false)), ruleReaches(rewritten, on("ben", false))], [false, true]);
  });

  it("with no author left, shared accounts only", () => {
    const orphan = { ...family, createdByUserId: null };
    assert.deepEqual([ruleReaches(orphan, on("ann", false)), ruleReaches(orphan, on(null, false)), ruleReaches(orphan, on("ann", true))], [false, false, true]);
  });

  it("a personal rule: its owner's accounts, shared ones included, nobody else's", () => {
    const personal = { scope: "personal" as const, ownerUserId: "ann", createdByUserId: "ann", writtenByUserId: "ann" };
    assert.deepEqual([ruleReaches(personal, on("ann", false)), ruleReaches(personal, on("ann", true)), ruleReaches(personal, on("ben", true))], [true, true, false]);
  });
});
