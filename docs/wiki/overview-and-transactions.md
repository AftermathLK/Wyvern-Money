# Overview and transactions

The two pages you'll open most: **Overview** for where things stand this month, and **Transactions** for every row
behind it. Both follow the scope switcher (All, Family, Personal) and the month picker in the top bar.

## Overview

![Overview: net worth, safe to spend, cash flow and spending by category](../images/overview.webp)

The cards, top to bottom by default:

- **Net worth**: what you own minus what you owe, with assets and liabilities, and the change over the last month, this
  year and the last year. The chart shows net worth, or **Assets vs. liabilities**, over 1M, 3M, 6M, YTD, 1Y or ALL.
- **Safe to spend**: this month's income − bills − savings − what's spent so far, with a marker for how far through the
  month you are. It needs Budget targets, or income this month, to show a figure (see
  [Budget, bills and forecast](budget-bills-and-forecast.md)).
- **Monthly cash flow**: income against expenses for the last 12 months, transfers left out, with the month's savings
  rate.
- **Spending by category**: the month's bills and everyday spending as a ring. **Reports →** opens the Categories report.
- **Needs review**: the newest transactions that came in or were categorized automatically and wait for a look. Pick a
  category to change it, press the check to say it's right, or **Mark shown reviewed** for all of them at once.
  **Review one by one** opens the quick review (see [Categories, rules and AI](categories-rules-and-ai.md#reviewing-one-at-a-time)).
- **Upcoming bills**: what's due in the next 14 days.
- **Watchlists**: saved reports with a target, and how close each is (see [Reports](reports.md#saving-and-watchlists)).
  It shows only for someone who has one.

Above the cards, three notes appear when they matter: a feed that has stopped updating (it links to Data coverage, see
[Troubleshooting](troubleshooting.md#data-coverage)), an account whose balance is heading below your low-balance line
(see [Budget, bills and forecast](budget-bills-and-forecast.md#low-balance-warnings)), and accounts in another currency, which no figure here
counts (see [Connecting accounts](connecting-accounts.md#accounts-in-another-currency)).

**Customize** (top right) arranges the page for you alone: a switch shows or hides each card, **Narrow** / **Wide** sets
its width on a large screen, the arrows move it up or down, and **Reset to default** puts everything back. Other members
keep their own arrangement.

Investment and retirement accounts don't count in cash flow, safe to spend, spending or the review queue unless you
switch them on (see [Connecting accounts](connecting-accounts.md#account-settings)). They always count in net worth, unless they are in another
currency.

## Transactions

![Transactions of a month, with filters, categories and accounts](../images/transactions.webp)

**Transactions** lists the month picked in the top bar. The tiles at the top add up the money in, the money out and the
difference for the rows shown, transfers and excluded rows left out (as Overview counts them).

### Finding rows

- **Filter this month** narrows the list as you type: payee, the bank's own text, notes, tags and category.
  **All months** next to it searches every month for the same words. The **Search transactions** box in the top bar
  (or **/**) does the same from any page. A search lists the 500 most recent matches; **Clear** goes back to the month.
- The status filter: **All transactions**, **Needs review**, **Uncategorized**, **Transfers**, **Excluded**, **Split**,
  **Pending** or **With receipts**.
- **In & out**, **Inflow** or **Outflow**; **Accounts** picks one or more accounts; **Category** picks one category, or
  **Uncategorized**. **Reset** clears every filter.
- Rows of accounts that don't count in cash flow are hidden until you press **Show … not in cash flow**, or pick that
  account in **Accounts**.
- The count on the right says how many rows of the month are shown. The list shows 50 at a time; click **Date**,
  **Payee**, **Category**, **Account** or **Amount** to sort.

The buttons at the top: **… need review** (when some do), the refunds you're waiting for (see
[Refunds and cards](refunds-and-cards.md#refunds)), **Review one by one**, **Add transaction** and **Import CSV**.

### Changing a row

- **Click the payee** to rename it. Press Enter to save.
- **Click the category** to pick another, or make a new one at the foot of the list. Your choice is remembered for that
  merchant (see [merchant memory](categories-rules-and-ai.md#merchant-memory)).
- The **⋯** menu on each row:

| Item | What it does |
| --- | --- |
| **Edit…** | Change a transaction you added by hand: account, amount, date, payee, category, notes |
| **Split…** | Share one charge between categories. The parts must add up to the charge; **Split evenly** and **Add part** help, double-clicking a part's amount gives it what's left, **Remove split** puts it back |
| **Household split ratio…** | Who carries this cost: **Even**, **Household default**, all one person, or any percentages that add up to 100%. Budget's household split summary uses it |
| **Notes & tags…** | A note and up to 20 tags, comma separated (e.g. `vacation, reimbursable`). Tags can be filtered in Custom reports |
| **Attach a receipt…** | A photo or PDF (see [Receipts](receipts.md)) |
| **Tax line…** | Put this row on a tax line, or keep it off one (see [Taxes and paystubs](taxes-and-paystubs.md)) |
| **Fee** | Call it a fee of a kind, or not a fee (see [Reports](reports.md#fees)) |
| **Expect a refund…** | Keep track of money that should come back (see [Refunds and cards](refunds-and-cards.md#refunds)) |
| **Link to the other side…** / **Unlink** | Pair a transfer with its other half (see [Matching and transfers](matching-and-transfers.md)) |
| **Mark as transfer** / **Not a transfer** | Transfers don't count as income or spending |
| **Exclude from totals** / **Include in totals** | Leave a row out of every total (a refund you'd rather not count, a duplicate); excluded rows are struck through |
| **Mark reviewed** | Take it off the review queue as it is |
| **History** | Every change to the row: who or what made it and when (see [Statements and history](statements-and-history.md#history)) |
| **Delete…** | Only for transactions you added by hand, and alert-email rows a statement hasn't confirmed yet |

Rows in accounts you can only view show an eye button with **History** instead of the menu.

### Several rows at once

Tick rows (the box in the header ticks the page; then **Select all …** takes every row the filters show) and a bar
appears at the foot: **Categorize**, **Reviewed**,
**Split ratio**, and under **⋯** **Exclude from totals** or **Include in totals**. The **×** clears the selection.
A change to more than 500 rows is saved in parts; if one fails, the message says how many were saved before it.

### Adding a transaction by hand

**Add transaction** (or an account's menu, which opens it for that account) records cash spending, a purchase the bank
feed missed, or a correction:

1. Pick the account, then **Money out** or **Money in**.
2. Type the amount (two decimals at most) and the date (not in the future, at most 20 years back).
3. Add the payee, and a category if you like. Left empty, your rules decide.

What happens to the balance is said under the account: in a manual checking, savings, cash or card account the entry
moves the balance from that day on (a balance you recorded later already counts it, so it stays). An account whose bank
reports the balance, or one whose value you set by hand (a house, investments, a loan), keeps its balance.

If the connection drops while saving, the form stays open and says so. Press **Add** again once you're back online: the
entry is never added twice.

Only transactions added by hand can be edited or deleted. Bank and imported rows can be renamed, recategorized,
split, tagged or excluded instead, so the next sync never fights your change. A transaction inside a locked statement
keeps its amount, date and account until the statement is unlocked.

## Tips

- Work through **Needs review** on Overview every few days; the more you confirm, the fewer new rows need a look.
- Use **Exclude from totals** rather than deleting for a row you don't want counted: it stays in the account's history,
  so balances and statement checks still add up.
- A split follows its charge when the bank posts it, even when the amount changes (a tip): check the parts when it comes
  back to review.

---

## Under the hood

- Overview: `src/app/(app)/overview/page.tsx`, cards in `src/components/overview/`, figures in `src/lib/data/overview.ts`
  (the 6 newest review rows; net-worth changes over 30 days, the year and 365 days). Each person's arrangement is
  `users.overview_layout` (`src/lib/finance/overview-layout.ts`, `saveOverviewLayoutAction` in `src/lib/actions/ui.ts`;
  null = the default). A new card needs an id in `OVERVIEW_CARDS` and an entry in the page's `cards` map.
- Transactions: `src/components/transactions/` (table, toolbar, bulk bar, row menu, dialogs; the filters and tiles in
  `rows.ts`), reads in `src/lib/data/transactions.ts`, actions in `src/lib/actions/transactions.ts` (rename, category,
  transfer, exclude, reviewed, bulk, splits, household split ratio) and `src/lib/actions/manual-transactions.ts`.
- Hand entries carry `external_id = manual:<uuid>`. Typed input is checked by `src/lib/finance/entry-input.ts` in the
  browser and on the server; where an entry moves a balance is `planBalanceShift` in `src/lib/finance/manual-entries.ts`.
- Splits: `src/lib/finance/splits.ts` (the parts must equal the charge, in one database transaction).
- The books check compares Overview's figures with plain database sums for every person in every scope.
