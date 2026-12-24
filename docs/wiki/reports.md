# Reports

**Reports** (`/reports`) answers "where did the money go?" over time. Seven views:

| View | Shows |
| --- | --- |
| **Cash flow** (default) | Income, spending and what's left, month by month, with a savings-rate line. |
| **Categories** (`/reports/categories`) | Spending by category across months. Click a category to see its transactions. |
| **Year over year** (`/reports/year-over-year`) | This year against last year, by month. |
| **Merchants** (`/reports/merchants`) | Where you spend most, grouped by merchant. |
| **Fees** (`/reports/fees`) | What fees and interest cost: by kind, month and account, with every charge listed. A home loan's interest is kept apart. |
| **Flow** (`/reports/flow`) | One month (or 12 months, this year, last year) as a flow chart from income to bills, everyday spending and savings, and a spending map by category. |
| **Custom** (`/reports/custom`) | Your own report: pick accounts, categories, merchants and tags, group it, save it, and give it a target to watch. |

## Using them

![The Cash flow report over twelve months](../images/cash-flow.webp)

- The **month picker** sets where a report ends; the period control sets how far back it goes.
- A month before your first transaction is dropped (the page says so).
- The **current month** is marked "so far": drawn lighter, left out of averages and off the savings-rate line.
- Transfers, excluded rows and split children are handled the same way as on Overview. A report's month always
  matches Overview's.
- Accounts in another currency than the household's aren't counted; a note above the report names them.
- Accounts left out of cash flow aren't counted: investment and retirement accounts unless their owner turned them
  in (an account's **Settings…**), so a brokerage's buys and dividends don't read as spending and income.
- Other members' personal categories appear as one masked row per person. Their details aren't shown.

**CSV** exports the report you're viewing. Money is plain decimals, and text that could be read as a
formula is safe to open in a spreadsheet.

## Fees

- A fee is found by its wording, with no AI: interest, late fees, overdraft and returned-item fees, ATM fees, foreign
  transaction fees, and account fees (monthly service, maintenance, wire, paper statement and the like). The bank's own
  category counts too when the feed sends one (Plaid's "Bank fees").
- The wording has to say fee or charge: "ATM withdrawal" isn't a fee, "Overdraft protection transfer" isn't, and a
  store's "club fees" or "service fee" on a ticket isn't either. A bare "Interest" counts only on a card or loan.
- A fee given back (a reversal, refund or courtesy credit) takes its amount off the total and says "given back".
- A mortgage's or home equity line's interest is listed, but kept out of the total: it would drown out everything else.
  It's a home loan when its kind is Mortgage or HELOC in Planning → Debt payoff, or the account looks like one.
- **Wrong?** The row's menu (here, or on Transactions under **Fee**) picks the kind, or **Not a fee**. That's kept as a
  `fee:` tag on the transaction, so it stays put; **Decide by its wording** puts it back.
- You're told when a new fee is charged (see Notifications). The period control and month picker work as on the other
  views, and **CSV** has every charge.

## Flow

![The flow chart: income on the left, where it went on the right](../images/money-flow.webp)

- The chart reads left to right: what came in (income, refunds, money taken back out of savings categories, and money
  out of account balances when more went out than came in) and where it went (fixed bills, everyday spending, what was
  set aside, debt paid back, what was left over). Hover a band to see its amount.
- When a month overspent, the card says how much came out of savings categories and how much out of balances.
- The spending map sizes each category by what it spent, colored by its group. Click a tile to list its transactions.
  A category where more came back than went out is listed beside it, since it takes away from the total.
- Its figures are the Cash flow report's, and the map's total is the Categories report's, for the same months.

## Custom reports

- Choose **Spending**, **Income** or **Set aside**, a period, and how to group it: by category, group, merchant,
  account, tag or month.
- Each filter (**Accounts**, **Categories**, **Merchants**, **Tags**) is either **Only these** or **All but these**.
  Typing in a filter's list matches whole words of the name.
- **Click a row** to list its lines underneath (up to 500). Another member's personal categories stay one masked row
  that can't be opened.
- **By tag**: a transaction with two tags counts under both, so the rows can add up to more than the total (the page
  says so). Lines without a tag form their own row. `tax:` tags belong to the Taxes page and aren't offered.
- With no filters and grouped by category, a custom report is exactly the Categories report.
- The address holds the whole report, so a link or a bookmark opens the same one.

### Saving, and watchlists

- **Save** keeps the filters, the grouping and the period under a name. **Just me** reports are yours alone. **The
  household** reports are everyone's to open and change, and they read only shared accounts and family categories
  (their filters can't name anything personal).
- A personal report keeps the scope it was saved in (All, Family or Personal), whatever the switcher shows later.
- Change a saved report and **Save changes** or **Undo changes** appear; **Save as new** keeps the old one.
- **Watch it against a target** makes it a watchlist: **Stay under** an amount (dining out under $400 a month) or
  **Reach** one (set aside $1,000 this month). Overview's **Watchlists** card shows each one as a bar ending at the
  month picker's month, with a note when you're spending faster (or saving slower) than the days so far allow. The card
  shows only when you have one.

## Tips

- Use **Categories** with a 12-month period to find slow creep in one category.
- Year over year is the honest check on a budget: compare the same months.
- Merchants groups by the normalized merchant name, so one store under several names shows once.
- A watchlist on one merchant or category is a quick check you see every time you open Overview.

---

## Under the hood

- Pure math: `src/lib/finance/reports.ts` (`viewAmount` mirrors `classifyFlows`); CSV in `src/lib/finance/report-csv.ts`.
- Reads: `src/lib/data/reports.ts` and `src/lib/data/report-pages.ts` (archived accounts left out, as on Overview).
- Export route: `/api/reports/export?report=…`, same cookies and access rules as the page.
- Flow: `src/lib/finance/money-flow.ts` (pure: the chart's sides from Cash flow's figures), `getFlowReport` in
  `report-pages.ts`.
- Custom: `src/lib/finance/custom-report.ts` (plain: the definition, filters, grouping, tag overlap), `getCustomReport`
  and `getCustomChoices` in `report-pages.ts`. Saved reports and watchlists: table `saved_reports` (in backups and
  Export my data), `src/lib/data/saved-reports.ts`, `src/lib/actions/reports.ts`, `src/lib/finance/watchlists.ts`.
- Fees: `src/lib/finance/fees.ts` (plain: wording, kinds, reversals, home loans, the summary), `getFeeReport` and
  `loadFeeItems` in `report-pages.ts` (a SQL prefilter, then `detectFee`), `setFeeKindAction` in
  `src/lib/actions/fees.ts`. `fee:` tags stay out of Custom's tag choices, like `tax:` ones.
- The books check confirms Flow = Cash flow and Categories, a custom report with no filters = Categories, and the Fees
  report = every row read without the prefilter.
