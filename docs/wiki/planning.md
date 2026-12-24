# Planning

**Planning** holds four tools: the **debt payoff planner** (`/planning`), **goals and sinking funds**
(`/planning/goals`), **bonuses** (`/planning/bonuses`) and **retirement** (`/planning/retirement`).

## Debt payoff

![The debt planner: avalanche, snowball and minimum payments](../images/debt.webp)

Lists the credit cards and loans in your scope (not archived, hidden or merged away). For each debt you enter:

- The **kind**: card, mortgage, HELOC (a home equity line), auto, student, personal or other. The app guesses
  from the account, and you confirm it.
- The **interest rate (APR)**, the **monthly payment**, and for a mortgage the **escrow** amount.
- For a card with an **intro rate**: the rate, the last month it applies, and whether it's **paid in full**.

Edit these from the planner or from the account's menu. Rates are typed as percentages (6.875%).

The planner then shows a payoff plan:

- **Avalanche** (highest rate first) saves the most interest.
- **Snowball** (smallest balance first) clears accounts fastest for the motivation.
- Your **extra** monthly money and any **one-time lump sum** roll over into the plan as debts are paid.
- Compare against **minimums only** (the baseline) to see the difference.
- Mortgages are included only when you switch them on (`?mortgages=1`).
- **Count my bonuses** adds the parts of your [bonuses](#bonuses) that go to debts, in their months, and says what they change.
  Switch it off to see the plan without them.

Interest is calculated monthly on the balance, to the cent. Payments start next month. The plan is an estimate:
rates change, and the bank's own schedule is what counts.

## Goals and sinking funds

![Goals with progress, what's needed a month, and the pace](../images/goals.webp)

Goals (`/planning/goals`) track money you're saving toward. A goal follows one of three things:

- **Accounts**: the total of the linked savings, investment or other asset accounts. You can count only what
  they gained after a date you choose.
- **A category** (an envelope): its budget minus what you've spent since you started budgeting it. Budget's
  "available" is the same number.
- **Manual**: a figure you type in and update yourself.

For each goal you set a target amount and a target month. The page shows:

- How much you need **each month** to be ready by the start of the target month.
- Your **pace**: the average change over the last up-to-three complete months.
- The **finish month** at that pace.
- A status: **reached**, **due**, **on track**, **behind**, or **open** (no month set). The real pace wins over the
  plan you typed.

A **sinking fund** repeats: once its month passes, the target rolls forward. **Mark done** archives a goal;
**Delete** removes it and leaves the accounts and categories untouched.

Family goals can be edited by any member, and they follow only shared accounts and family categories.
Personal goals belong to their owner.

## Bonuses

Bonuses (`/planning/bonuses`) are for money that comes once, or once a year: a bonus, incentive pay, a tax refund. For each
one you set:

- **What you'll keep**: your own estimate, after taxes and whatever else comes out of it.
- **The month** it's expected, and whether it comes **every year**.
- **Where it goes**: parts of it to the debt payoff plan (in its order), to one card or loan, or to a goal. Whatever you
  don't assign shows as "not planned".

Debt payoff and Goals then count those parts in their months. A goal that a bonus covers needs less each month; money that
comes in the goal's own month or later is flagged, because a goal is ready by the *start* of its month.

**From your paystubs** lists the months your past bonuses came in, what each paid and about how much of it you kept, worked out
from the usual checks around it. "Plan" starts a bonus from last time's figure. A past bonus doesn't promise the next one.

Once a bonus has come and you've paid the debt or moved the money, choose **Mark used** so it isn't counted on top of the new
balance. A yearly one moves to next year; a one-time one leaves the list.

Only you see your bonuses. A part you send to a shared debt or a family goal changes only your own view of it. The cash-flow
forecast leaves bonuses out.

## Retirement

![The retirement projection, with its assumptions](../images/retirement.webp)

Retirement (`/planning/retirement`) shows where your savings go from today to the end of a plan, on your own assumptions.
It's an estimate, not advice: it doesn't know what markets will do, and it doesn't look at taxes.

You set:

- **When you were born, when you retire, and how long the plan runs.** The birth year comes from Taxes → 401(k) & HSA
  when you've filled it in there.
- **Savings today**: tick the accounts that count (retirement and investment accounts start ticked) and add money saved
  elsewhere. Balances are today's.
- **Until you retire**: what you put in a year, the return a year and its **ups and downs**. Your last full year's 401(k)
  and HSA money from your paystubs is offered with "Use it".
- **In retirement**: what you spend a year, the return a year once retired and its ups and downs, and inflation. What you spend now (the average
  month of the last year, in the accounts you see) is offered too. Spending is before taxes, so put what taxes will take in it.
- **Income in retirement**: Social Security (your estimate is on your statement at ssa.gov), a pension or rent, a year from
  an age. Each one rises with inflation or stays as typed (many pensions don't rise).
- **Life events**: money in or out at an age, once or every year through an age: a car, college, a wedding, an
  inheritance, a home sold.

Amounts are in **today's dollars**: the plan raises them with inflation year by year. Each year your savings grow at that
year's return, then the money put in, spent and received moves at the year's end.

What you see:

- **At retirement**: your savings the year you retire.
- **Savings last**: to the end of the plan (with what's left), or the age they fall short.
- **Spending that lasts**: the most you could spend a year, in today's dollars, without falling short before the end.
- **Earliest age it lasts**: the youngest you could retire with the spending you typed.
- **Savings by age**, in today's dollars or in the dollars of each year, and a **year by year** table.

These use the average return every year. Real markets go up and down, so **Chance your savings last** runs the same plan
through 5,000 made-up markets: each year's return is drawn at random around your average, and "ups and downs" is how far
a usual year strays from it (one standard deviation: stocks alone have swung about 15-20% a year, a mix with bonds less;
0 makes every market the steady one). It shows:

- the share of markets in which savings last to the end of the plan;
- the worst 1 market in 10: the age by which it falls short, or what it has left at the end;
- the middle market at retirement, with the middle half of markets around it;
- a chart of savings by age: the band 8 markets in 10 fall in, the middle half, the middle market and the steady line.

Ups and downs pull the middle market below the steady line even with the same average return: a bad year early leaves
less to grow later. "Other markets" draws a new set; the figures move a little, which is the luck of the draw. Every
plan on the page meets the same markets, so the side-by-side table's "Chance savings last" compares plans, not luck.
Years are drawn on their own and inflation stays steady, so this is a range of what your assumptions allow, not a
forecast.

Save up to **three plans** and they appear side by side, on one chart and in one table. A saved plan keeps what you typed;
its results are worked out again each time from today's balances. Only you see your plans, whatever your role, and a plan
counts only accounts you can see: if an account stops being one you see, the plan says so and leaves it out.

## Tips

- Start with one debt and the avalanche plan. Switch to snowball if you need quicker wins.
- For a yearly bill, make a sinking fund with a repeat and a target one month before it's due.
- Don't count a goal account twice; use "count from" for money that was already there.

---

## Under the hood

- Debt math: `src/lib/finance/debt.ts` (plain, browser and server; the page computes in the browser). Terms are
  `accounts.metadata.debt` (`DebtInfo`), written with `jsonb_set`; rates are integer thousandths of a percent.
  Actions: `src/lib/actions/debt.ts`; reads: `src/lib/data/debt.ts`.
- Goals: `goals` and `goal_accounts` tables (both in backup `TABLES`). Math: `src/lib/finance/goals.ts`.
  Progress is worked out per request in `src/lib/data/goals.ts` and never stored.
- Bonuses: the `planned_bonuses` table (in backup `TABLES`, always one person's own). Math: `src/lib/finance/bonuses.ts`
  (planned) and `src/lib/finance/past-bonuses.ts` (off the paystubs); reads in `src/lib/data/bonuses.ts`, actions in
  `src/lib/actions/bonuses.ts`.
- Retirement: the `retirement_plans` table (in backup `TABLES`, always one person's own, at most three each; it keeps only
  what was typed). Math: `src/lib/finance/retirement.ts` (plain, browser and server; the page computes in the browser);
  reads in `src/lib/data/retirement.ts`, actions in `src/lib/actions/retirement.ts`. The books check compares each plan's
  start with plain SQL. The chance of success (`simulate`) draws each year's return as a lognormal whose average is the
  typed return and whose standard deviation is the typed ups and downs, from a seeded generator per market (the same
  seed, the same markets, in every browser); with no ups and downs every market is the plain projection to the bit.
  The browser runs it after the page appears and again as you type, without holding up the typing.
