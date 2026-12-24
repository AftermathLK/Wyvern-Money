# Budget, bills and forecast

These pages work together: **Budget** (what you planned to spend this month), **Recurring** (bills and income
that repeat), **Recurring → Subscriptions** (what your subscriptions cost and which to look at) and
**Recurring → Forecast** (where each account's balance is heading).

## Budget

![The month's budget by category, with safe to spend and the household split](../images/budget.webp)

Open **Budget** and pick the month with the top-bar month picker.

- The grid lists categories by group. Type a target in a category and press **Enter** (or leave the box) to
  save it. **Escape** cancels.
- Each row shows what is **available**, spent so far and a progress bar with a pace marker: where you'd be
  if spending stayed even through the month. Fixed bills are judged against the whole month.
- A category's menu sets its **mode**:
  - **Monthly reset**: unspent money goes away at month end.
  - **Rolls over**: unspent (or overspent) money carries into next month.
- **Auto-fill** fills targets from your 3-month average, or from the months you have when your history is shorter. You can fill only empty targets, replace all (after a
  confirmation), or copy last month's targets.
- **Safe to spend** is what remains after this month's bills and budget targets, to date.
- Spending in categories you haven't budgeted shows as **Unbudgeted**.
- Family and shared categories are listed apart from personal allowance categories. The household split summary
  compares what each person covered with their fair share of the default split (hidden in Personal scope).

Transfers and excluded transactions never count toward the budget, and neither do accounts left out of cash flow
(investment and retirement ones unless switched on; see [Connecting accounts](connecting-accounts.md#account-settings)).

**CSV** (beside Auto-fill) downloads the month as the grid shows it.

### Year

![The budget year: every category, month by month](../images/budget-year.webp)

**Budget → Year** (`/budget/year`) lays out the year of the month picker's month: months across, categories down,
with a year-to-date column through the picked month.

- **Actual**, **Budgeted** or **Difference** (budgeted − spent; for income, received − budgeted: above zero is
  better).
- Each month is what the Budget page shows for it. A rollover envelope's carried-in money isn't counted here.
- Months still to come show "—" except under Budgeted. The foot adds up income, spending and savings, and what
  wasn't in the budget.
- **CSV** downloads the whole year, with cents.

## Recurring: bills and income

![The bill calendar, and the lowest balance ahead](../images/bills.webp)

Open **Recurring** (`/recurring`).

- **Suggested** patterns: the app spots repeating charges and deposits (weekly through annual). Press **Track**
  to keep one, or **Dismiss** if it isn't a real bill.
- **Tracked** series: edit the amount, due day, account and category; **pause** one or delete it. A bill due on the 31st
  falls on the last day of shorter months and goes back to the 31st after; for one, pick a **Next due** date on a 31st.
  **Twice a month** says which two days it means; for the 1st and the 15th, pick a date on the 1st.
- The month calendar shows each bill; on a narrow screen it becomes a list.
- Bills paid by card show on the card's statement, and reach your checking account through the card payment.

## Subscriptions

![The subscription audit: price rises, duplicates and renewals](../images/subscriptions.webp)

Open **Recurring → Subscriptions** (`/recurring/subscriptions`). It lists your subscriptions with what each costs
a year and how its price changed, and points out the ones worth a second look.

A **subscription** is either:

- a tracked bill marked as one (the **Sub** badge on Recurring), or
- a charge of the same amount that repeats in your history and comes from a known service (Netflix, Spotify,
  a membership…) or sits in a category called *Subscriptions*. These show as **Found** until you track one.

The tiles: **A year of subscriptions** (each running one's price times its charges in a year), **Charged in the
last 12 months** (what actually went out, stopped ones included), **Price rises** in the last year with what they
add a year, and how many are **Worth a look**.

**Worth a look** gives each one its reason:

- **Up from $13.99 to $15.99**: its price went up in the last year, with what that adds a year.
- **Nothing else charged to Old Store Card in 90 days**: an old card that carries only this charge is easy to
  forget.
- **Also paid as Hulu from Joint Checking**: the same service paid twice.
- **New: first charged Sep 13**: within the last 120 days. A free trial that turned into a charge?
- **Renews Dec 17**: a yearly, half-yearly or quarterly charge within 30 days (or one that's due and hasn't
  charged yet).
- **Charged Nov 15, after it was paused here**: you paused it on Recurring, but the charges kept coming.

Press **Keep it** if you still use it: its signs go quiet for a year (a later price rise still shows), and a found
one becomes tracked. **Charges** opens its transactions. Wyvern Money can't cancel anything: cancel with the
provider, and once the charges stop it leaves the list.

The list runs most expensive first. Open a row for its price history (each price, since when, how many charges),
what it cost in the last 12 months and a link to its charges. Its **⋯** menu:

- **Track as a subscription** (a found one). It takes its account's scope: shared account → family, personal
  account → yours alone.
- **Track at $15.99**: a tracked amount that's behind the latest charge, so bill reminders and the forecast use
  today's price.
- **Pause** / **Resume**, **Not a subscription** (it stays a tracked bill), **Not recurring** (dismisses it).

**No longer charged** lists tracked subscriptions with no charge for about one and a half periods. **Pause** them
so reminders and the forecast leave them out.

How prices are read: a subscription's price is its latest price. A change counts once the new price has been
charged. A single odd charge between two equal ones (a prorated month, a one-off add-on) is set aside, so it isn't a
rise. Charges between half and double the price count as that subscription's. The page reads about two years of
history, so a yearly membership has charged twice by the time it renews.

You see only subscriptions on accounts you can see in the scope. Another member's personal ones never show.

## Cash-flow forecast

![The forecast of one account, and what moves it](../images/forecast.webp)

Open **Recurring → Forecast** (`/recurring/forecast`). Pick 30, 60 or 90 days.

It projects each **checking, savings and cash account** on its own (never pooled), using:

- Bills and income you track that aren't paid yet. A bill up to a week late counts as today.
- Repeating patterns the app detected that you haven't tracked or dismissed, income included.
- **Card payments**, from linked transfer pairs: the usual day and an amount based on the card's recent
  cycles.
- **Everyday spending** (optional, on by default): the average of your non-recurring spending over the last 90
  days. One-off purchases of $1,000 or more are left out.
- **Your paychecks**, when you keep your paystubs here (see below).
- **Usual deposits** (optional): regular inflows that don't repeat exactly, such as irregular pay.
- **Expected refunds** (optional, off by default; the switch shows once you expect one, see
  [Refunds and cards](refunds-and-cards.md)): each counts on its due day into its charge's account, and a late one today
  for a week. One whose deposit may already be here doesn't count, so it's never counted twice. Low-balance warnings leave
  refunds out.

Toggle these with the page's options (`?everyday=0`, `?deposits=0`, `?refunds=1` in the address).

### Paychecks ahead

With at least three recent stubs under **Taxes → Paystubs**, the forecast plans your pay from them instead of guessing from
past deposits. The **Paychecks ahead** card lists each check: the date, the net pay, and the account each part goes to.

- A check is like your last usual one. It grows when your 401(k) reaches the year's limit (or Social Security its wage
  base) and drops back in January; the card says when and by how much.
- A payday on a weekend or bank holiday moves to the business day before.
- A stub you've saved whose deposit hasn't arrived counts at its exact amount, reimbursements included.
- Raises, bonuses and overtime aren't guessed. A raise counts once two checks in a row show it.
- A part that goes to an account the app doesn't have, or to an investment account, is listed but moves no balance here.
- Low-balance warnings count these paychecks.
- **Only you see this.** Paystubs are private, so in a shared account others see your pay as an ordinary repeating deposit.

### Low-balance warnings

You get an alert when an account is headed below your threshold: either its balance is now above the line and
the forecast drops below it, or it's not overdrawn now and the forecast goes below zero.

- Set the line (default **$100**) and the look-ahead (default **14 days**) under **Settings → Notifications**.
- A warning ignores usual deposits, since they may come late. It is also quiet for 7 days per account.
- The warning links to the forecast with deposits turned off, so you see the dip as it would happen.
- Overview shows the same warning as a note.

## Tips

- Set bills and income in Recurring first; the forecast is only as good as the tracked series.
- Use **Rolls over** for categories like gifts or travel that you save for across months.
- If the forecast looks too low because of a one-off purchase, mark it as excluded or move it to its own category.
- Look at **Subscriptions** every few months. A service named only by its card descriptor may be missed: put it
  in a category called *Subscriptions* and it shows up.

---

## Under the hood

- Budget math (rollover, pace, safe to spend): `src/lib/finance/budget.ts`. Reads: `src/lib/data/budget.ts`.
  Year: `src/lib/finance/budget-year.ts` (pure), CSVs `src/lib/finance/budget-csv.ts` and
  `/api/budget/export?period=month|year`. The books check confirms the year equals its twelve months.
  Targets are `budget_allocations` rows (unique per category and month).
- Recurring detection and matching: `src/lib/finance/recurring.ts`; series in `recurring_series` (dismissed series
  keep a `dismissed_at`). A stepped price (`src/lib/finance/price-levels.ts`: same price = within 5¢ or 1%) is one
  fixed pattern at today's price.
- Subscription audit: `src/lib/finance/subscriptions.ts` (pure: yearly cost, price changes, flags), reads in
  `src/lib/data/subscriptions.ts` (cron-safe, `AUDIT_HISTORY_DAYS` = 760), actions in
  `src/lib/actions/recurring.ts`. **Keep it** sets `recurring_series.reviewed_at`; a flag that arose before it
  stays quiet, except a charge after a pause. Alerts: type `subscription`, preference `notify_subscriptions`,
  dedupe `subprice:<account>:<merchant>:<date>` and `renew:<account>:<merchant>:<date>`.
- Forecast: `src/lib/finance/forecast.ts` (pure), `src/lib/data/forecast.ts` (cron-safe). Paychecks:
  `src/lib/finance/paychecks.ts` (pure). Low-balance alerts:
  `src/lib/notify/jobs.ts` (`low_balance`, dedupe `lowbal:<account>:<date>`; settings
  `low_balance_threshold_cents`, `low_balance_days`).
