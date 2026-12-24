# Categories, rules and AI

Every transaction has a **category** (Groceries, Rent, Paycheck…) and the app tries to fill it in for you.
It does so in this order:

1. **Rules** you wrote (see below).
2. **Merchant memory**: what you chose last time for the same merchant.
3. The **provider's hint** from the bank feed, if there is one.
4. The **AI categorizer**, if you turned it on (suggestions only; you approve them).

Anything still unclear shows up under **Needs review** on Overview, where you can set a category and mark it
reviewed, or go through them one at a time (below).

## Reviewing one at a time

![Quick review: one transaction, its category, Skip and Accept](../images/review.webp)

**Review one by one** (on Overview's Needs review card and at the top of Transactions, or Ctrl/Cmd+K → Review
transactions) opens `/transactions/review`: one transaction that needs review at a time.

- **On a computer**: **Enter** or **A** accepts it (keeps the category shown and marks it reviewed), **C** picks a
  category, **S**, **J** or **→** skips, **K** or **←** goes back, **T** marks it a transfer, **E** excludes it, and
  **U** or **Ctrl/Cmd+Z** undoes the last step.
- **On a phone**: swipe right to accept, left to skip. The buttons do the same.
- **Undo** puts the transaction back exactly as it was: category, reviewed, transfer and excluded. If it has since
  been linked to the other side of a transfer, or its old category can't be set from your account, it says so and
  leaves it.
- Everything else (split, notes, receipts, linking a transfer…) is in the **⋯** menu, as in the table.
- Rows in accounts you can only view are shown but can't be changed.
- Accounts left out of cash flow (investment and retirement ones, unless their owner switched them on) don't send
  rows here: a fund's buys and reinvested dividends aren't everyday spending to categorize.
- At the end, **Go through them again** goes back over the ones you skipped.

## Categories and groups

Open **Budget → Categories** (`/budget/categories`).

- Categories sit in **groups** (Housing, Food, Income…). A group's kind decides where it counts in the budget.
- **New category…** and **Manage categories** are at the foot of every category picker too.
- Any member can add, rename, move, hide or delete **family** categories and groups. **Personal** ones belong
  to their owner only.
- A category can be **deleted** only when nothing uses it. Otherwise **hide** it: it stays on past transactions
  and leaves the pickers.
- Starter groups can be renamed but not deleted; a group can be deleted when it's empty.
- A category can also be placed on a **tax line** (see [Taxes and paystubs](taxes-and-paystubs.md)).

Names are unique within a group, ignoring capitals.

## Rules

![The rules list, in the order they run](../images/rules.webp)

Open **Rules & Learning** (`/rules`). A rule says: *if* a transaction matches these conditions, *then* do
these actions.

- **Conditions**: text in the description or payee (contains, equals, starts with, or a regular expression),
  an amount range, direction (money in or out), and which accounts.
- **Actions**: set the category, the payee, tags, mark it a transfer or excluded, mark it reviewed. *Stop
  processing* keeps later rules from changing it.
- **Split it**: instead of one category, a rule can split the charge, either **by percent** (parts adding up to
  100%) or **amounts, then the rest** (for example $20.00 to Gifts and the rest to Groceries).
  - Always to the cent: the parts add up to the charge exactly, and a leftover cent goes to the part that was closest
    to getting it ($10.00 in thirds is $3.33, $3.33 and $3.34).
  - A charge smaller than the fixed amounts goes wholly to the "rest" category and is marked for review. Refunds
    split the same way.
  - It works the same for bank syncs, imports, alert emails and transactions you add by hand. A file's own
    categories win in an import.
  - A split you made yourself is never replaced. **Run on existing…** redoes only splits a rule made, and running a
    rule twice changes nothing the second time.
- **Matches pattern** takes a regular expression, such as `^(NETFLIX|HULU)`, of up to 200 characters. It runs on RE2, which can't be made to
  hang; in return it has no lookaheads, lookbehinds or backreferences (`(?!…)`, `(?<=…)`, `\1`).
- The preview updates as you type, showing which rows would match.
- **Priority** is household-wide: rules run top to bottom.
- **Run on existing…** re-runs a rule on past transactions in accounts you can edit (up to 5,000 rows).
  Edits you made by hand are skipped unless you choose to include them.

**Where a rule runs**

- A **personal** rule runs on the accounts you own, and only you see it.
- A **family** rule runs on shared accounts, and on the private accounts of the person who wrote it. It never runs on another
  member's private accounts. Everyone sees it, and it can only set family categories. Want it on your private accounts too? Make your own.
- When an admin changes what someone else's family rule does, it becomes theirs in this respect: it runs on the admin's private accounts
  instead. Switching it on again or moving it counts too, since either lets it do more; renaming it or switching it off changes nothing.
- A family rule can be limited to shared accounts only, since everyone sees it. For one of your private accounts, make a personal rule.
  If an account a family rule names is made personal later, the others no longer see that account in the rule, nor a rule that was only
  about it. It goes on running there if it is the owner's own rule.
- Each rule shows how many of the transactions *you* can see it matches, and the newest of them.

## Merchant memory

Each time you correct a category or payee, the app remembers it for that merchant. Open
**Rules & Learning → Memory** (`/rules/memory`) to see, confirm, edit or delete what it has learned.

Where a correction is stored depends on where it was made:

- A correction on a **shared account** to a **family** category becomes **family memory**, used by everyone.
- A correction on a **personal account**, or to a **personal** category, becomes your **personal memory**. Other
  members never see it.

So learning from your private accounts stays private. That goes for what the app does with it too: on a **shared** account your personal
memory only fills in what already stands there. A name you gave a merchant on a private account never appears on a shared one by
itself.

When a rule sets the payee, that name wins over a learned one; the category can still come from what was learned.

A name that doesn't say who was paid is never learned: every paper check is just "Check", and the same goes for a plain
"Deposit" or "Withdrawal". Those wait in review. If some of them do follow a pattern (a rent check of the same amount
every month, or every ATM withdrawal), make a rule for them. An entry learned before this says **Not used**; **Forget**
removes it.

## The AI categorizer

Optional. An admin sets it up under **Rules & Learning → AI** (`/rules/ai`) with an OpenAI-compatible endpoint
(a hosted model or a local one) and its API key. Press **Test connection** to check it.

- **Categorize unreviewed** runs it on rows that still need a category.
- After each sync it can run automatically, for **shared accounts only**: categorizing when its switch on this page is
  on (off at first), and checking new transfer suggestions when that switch on **Rules & Learning → Transfers** is on (on at
  first). Personal accounts are sent only when their owner presses **Categorize unreviewed** or **Check with AI**.
- AI suggestions are never applied silently. They appear in a review queue; **Approve** saves the category
  and teaches merchant memory, **Reject** discards it.

### What it sends

Only the bank's wording of the transaction, whether it's money in or out, the amount, and the names of the categories
to choose from. Numbers of four digits or more (account, card, phone and reference numbers) are taken out of the wording first; what the
bank wrote in words stays, and that can be a person's name ("Zelle to …"). It never sends account names, balances or paystubs. The AI can also flag a
row it thinks is a transfer; you still decide (see [Matching and transfers](matching-and-transfers.md)).

The key is stored encrypted and is never shown again.

### Identifying cards from photos

A collection's **From a photo** reads the card on your own device and looks the name and number it found up in a card catalog. No AI
is involved, and the photo stays with you.

When it can't read a card, an AI can: turn on **Identify cards from photos** on the same page (off by default, an owner or admin; it needs
a model that reads images). **Ask the AI** then appears beside the matches. Only that button sends the photo: shrunk on your device, once,
with a fixed question (which card is this, its name and number). The answer only fills the card search, where you pick the card. The photo
isn't kept, and nothing else goes with it (see [Investments](investments.md#collections)).

To let an AI assistant *read* your finances and answer questions about them (a different thing: it sends what it
reads to the assistant's service), see [AI access](ai-access.md).

## Tips

- Fix the first month carefully. Merchant memory then handles most of the rest.
- Use a rule for things memory can't guess: a payee that varies, or a charge you always share (a split rule).
- Keep personal spending in personal accounts and personal categories so it stays yours.

---

## Under the hood

- Categorizer order and writes: `src/lib/finance/categorize.ts`; merchant keys from `normalizeMerchant` in
  `src/lib/finance/merchant.ts` (changing it needs a backfill).
- Rules: `rules` table, `src/lib/actions/rules.ts`, matching in `src/lib/finance/rules.ts`; memory: `merchant_memory`
  (unique on household, owner, merchant key).
- Split rules: `rules.actions.split` (`RuleSplit`); the parts are worked out in `src/lib/finance/rule-split.ts`
  (`planRuleSplit`) and written by `insertPlannedSplits` in `src/lib/finance/splits.ts` on every path.
- Quick review: `src/components/transactions/quick-review.tsx`; Undo is `restoreReviewStateAction`.
  `memoryOwnerFor()` decides personal vs family.
- AI: `src/lib/ai/categorizer.ts` (batches, `needs_review` results). Settings in `ai_settings` (key encrypted with
  `APP_ENCRYPTION_KEY`).
- Categories: `src/lib/actions/categories.ts`, rules in `src/lib/finance/category-edit.ts`, reads in
  `src/lib/data/categories.ts`.
