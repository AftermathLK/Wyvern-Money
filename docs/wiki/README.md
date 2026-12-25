# Wyvern Money wiki

Wyvern Money is a self-hosted money app for a household: one owner, optional members, and a shared
view of the family's money next to private accounts for each person. This wiki is for two readers:

- **Household members** who use the app: setup, everyday tasks, and tips.
- **Whoever maintains it**: how it works and where things live. Each page ends with an
  *Under the hood* section for them, and [How it's built](../architecture.md) has the overview.

Every page uses the names the app shows (page titles, button labels). Examples and pictures use made-up names and
numbers: they show the demo household.

![Wyvern Money on a computer and a phone](../images/hero.webp)

## Pages

| Page | What it covers |
| --- | --- |
| [Installing](installing.md) | From nothing to running with Docker Compose, a secure address, linking banks, backups, updating, going back, moving |
| [Getting started](getting-started.md) | First owner via `/setup`, members and invite links, roles, two-factor sign-in, passkeys, installing on a phone |
| [Overview and transactions](overview-and-transactions.md) | The Overview cards and Customize, finding and changing transactions, the row menu, several rows at once, adding one by hand |
| [Connecting accounts](connecting-accounts.md) | Plaid, SimpleFIN Bridge, SnapTrade, manual accounts, merged duplicate feeds, hiding and archiving, sharing |
| [Importing](importing.md) | CSV and PDF statement imports, bulk import, duplicates, Undo, statement balances |
| [Statements and history](statements-and-history.md) | Reconciling and locking statements, PDF statements in one click, unlocking, each transaction's change history |
| [Email alerts](email-alerts.md) | Recording a card's bank alert emails (Synchrony): a mailbox for alerts, cards, confirming with statements |
| [Receipts](receipts.md) | Photos and PDFs on transactions: attaching, who sees them, what happens when transactions change |
| [Refunds and cards](refunds-and-cards.md) | Expected refunds and the deposits that settle them, card use, closing dates, cash buffer |
| [Matching and transfers](matching-and-transfers.md) | Transfer detection and review, linking and dismissing, window settings, why a transaction shows twice |
| [Categories, rules and AI](categories-rules-and-ai.md) | Categories and groups, rules, merchant memory, the AI categorizer and what it sends |
| [Budget, bills and forecast](budget-bills-and-forecast.md) | Monthly budget and the year view, recurring bills and income, subscription audit, cash-flow forecast, low-balance warnings |
| [Investments](investments.md) | Holdings, quotes, performance, tax lots, manual holdings, collections |
| [Home values](home-values.md) | Property balances, the Zillow and Redfin links, RentCast estimates and the monthly cap |
| [Reports](reports.md) | Cash flow, categories, year over year, merchants, fees and interest, flow chart and spending map, custom reports and watchlists, CSV export |
| [Planning](planning.md) | Debt payoff planner, goals and sinking funds, bonuses, retirement |
| [Taxes and paystubs](taxes-and-paystubs.md) | Tax year summary, paystub figures, pay history, 401(k) and HSA limits, Paperless-ngx link |
| [Notifications and push](notifications.md) | Alerts, the notification drawer, quiet hours, push on phones |
| [Backups and restore](backups.md) | Manual and nightly household backups, restoring, Export my data |
| [AI access](ai-access.md) | Letting an AI assistant read your finances (MCP): tokens, what it reads, revoking |
| [Running on Unraid](running-on-unraid.md) | Deploy and update flow, environment variables, health check, logs |
| [Troubleshooting](troubleshooting.md) | Stale data, re-linking, data coverage, service-worker cache, common fixes |
| [Privacy model](privacy-model.md) | What other household members can and cannot see, and what leaves the server |
| [Security](security.md) | How sign-in, saved keys and backups are protected, what isn't encrypted, and your part |

## Quick orientation

- **Navigation.** The sidebar has Overview, Accounts, Transactions, Budget, Reports, Investments,
  Recurring, Planning, Taxes and Rules & Learning. Settings sits at the bottom. On a phone, the bottom bar
  holds the four main pages and the rest are in the menu.
- **Scope switcher** (top bar): *All* shows everything you may see, *Family* shows only shared
  accounts and family categories, and *Personal* shows only your own personal accounts.
- **Month picker** (top bar): most pages work on one month at a time.
- **Ctrl/Cmd+K** opens a palette from anywhere: type to jump to a page, an account, a category or a merchant, or to
  add a transaction, review, sync now or switch scope. **/** still goes to the search box.
- **Overview** is yours to arrange: **Customize** shows or hides cards, moves them up or down and makes them wide or
  narrow. Other members keep their own (see [Overview and transactions](overview-and-transactions.md)).
- **Money** is stored in whole cents, so totals add up exactly.
