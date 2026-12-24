# Matching and transfers

A **transfer** is money moving between two of your own accounts: a checking account paying a card, savings
to checking, a brokerage funding. Transfers are left out of income and spending, so moving money never
looks like a bill or a raise.

## How the app finds transfers

After every sync, import and merge, the app looks for an **outflow** and an **inflow** of exactly the
same amount in *another* household account, within the **transfer window** of each other. It pairs the
closest two first.

- **Linked** pairs are counted as transfers.
- **Suggested** pairs (further apart than the window, but still plausible) wait for a person to decide.
- Single rows that *look* like transfers, such as a card payment received with nothing to pair it with,
  are listed separately.

The app only pairs accounts you can see. A pair shows only when both sides are visible to you.

By itself the app pairs two accounts only when **one person could have linked them**: someone who owns, or can edit, both. Two private
accounts of two people are never paired, however well the amounts fit, so nobody's row is marked by what is on an account they can't see.
Two accounts in different currencies are never paired either.

When you say a pair isn't one (**Not a pair**, **Unlink**, or changing the row so it no longer fits), **both** rows are let go: each counts as
income or spending again, and one without a category waits in **Needs review**. The same happens when the other half goes away: its
account or connection is removed, its import is undone, or its bank takes it back.

## Review them on the Transfers page

Go to **Rules & Learning → Transfers** (`/rules/transfers`).

- **Suggested pairs**: **Link** to confirm, or **Not a pair**. **Undo** reverses your last choice.
- **Look like transfers, but nothing to pair with**: use **Link…** to choose the other side, **Mark as
  transfer** if it moves money but its other side isn't in the app (for example an account you don't track),
  or **Not a transfer**. **Mark N card payments as transfers** does the obvious ones in bulk.
- **Linked transfers**: the list of what's linked. **Unlink** removes a pair (it stays unlinked; the app
  won't re-pair a dismissed one).

You can also do this from a transaction: its menu has **Link to the other side…** and **Unlink from <account>**.
Linking needs editor access to both accounts, the amounts must be exact opposites, and the two rows must be in
different accounts.

## Settings

On the same page, owners and admins can change:

| Setting | Default | What it does |
| --- | --- | --- |
| Link automatically | On | Pairs exact matches within the auto-link window without asking. Turn it off to review everything. |
| Auto-link window | 3 days | How far apart the two sides can be and still be linked automatically (same day up to 7 days). |
| Suggest pairs up to | 10 days | How far apart a suggested pair can be (5 to 31 days, never less than the auto-link window). |
| Let the AI review new suggestions after each sync | On | Once the AI categorizer is set up and on, asks it about the leftover candidates in **shared accounts**; its answers are hints, nothing is linked. Does nothing while the AI is off. See [Categories, rules and AI](categories-rules-and-ai.md#the-ai-categorizer). |

**Match all history now** re-runs the matcher over everything, including when auto-linking is off.
Members see these settings but can't change them.

A person's decision always wins: a dismissed pair is never re-paired automatically.

## Why a transaction appears twice

Usually one of these:

1. **Two feeds report the same account.** For example SimpleFIN and Plaid both connect a bank. Fix: merge
   the two accounts (**Accounts → Review & merge**, see [Connecting accounts](connecting-accounts.md#merged-duplicate-feeds)).
   Merging keeps each transaction once (how it decides: [Connecting accounts](connecting-accounts.md#how-merging-tells-one-purchase-from-two)).
2. **A statement and a sync overlap.** You imported a PDF or CSV for last month, and the sync also brought
   those rows. Re-importing the same file is a no-op, but a sync can't always tell that a pending row and its
   posted version are the same. Check **Transactions** for the pair; if one is pending, it usually goes
   away once posted.
3. **The same purchase in two accounts.** A card and a store card both report it, or a payment shows on both
   sides. If the two accounts really are different, a transfer link fixes the totals: use **Link to the other
   side…** on one of them.
4. **Two identical purchases on one day** are *two* rows, not a duplicate. If you only see one, check that the
   second came in on the import.

If a transaction is genuinely a duplicate, you can exclude it from totals from its menu, or delete it if it
was added by hand.

## Tips

- Keep the window at 3 days for most banks. Raise it to 7 only if card payments post late.
- Turn off **Link automatically** while you're setting up a new household, then turn it on once the suggestions
  look right.

---

## Under the hood

- Matcher: `src/lib/finance/transfers.ts` (`detectTransfers`, greedy, smallest gap first; `since` applies to
  the newer side of a pair). Runs after syncs, imports and merges unless `households.transfer_auto_match` is off.
- Who a pair needs: `oneEditor` in the same file; letting both sides go: `dissolvePair`.
- Verdicts: `transfer_reviews` (`dismissed` always wins; `ai_*` values are hints only). Actions:
  `src/lib/actions/transfers.ts`; reads: `src/lib/data/transfers.ts`.
- AI review: `src/lib/ai/transfers.ts`. It sends direction, amount, account type, the bank's wording without its longer numbers
  (`src/lib/ai/description.ts`) and the day gap, never account names.
- Settings columns: `households.transfer_window_days`, `transfer_suggest_days`, `transfer_auto_match`,
  `transfer_ai_auto` (migration 0005).
