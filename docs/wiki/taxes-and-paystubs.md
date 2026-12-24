# Taxes and paystubs

Four pages: **Taxes** (`/taxes`) for the year's tax summary, **Paystubs** (`/taxes/paystubs`) for your pay
figures, **Pay history** (`/taxes/pay-history`) for your pay over the years, and **401(k) & HSA**
(`/taxes/contributions`) for how the year's limits are filling up. The year of the first two defaults to last year until April 30 (change it with the year picker).

## The tax year

![A tax year: income by line, and what was withheld](../images/tax-year.webp)

Taxes lists the tax lines the app can place, in three sections. Each line totals the transactions placed on it.

Placement works in this order:

1. A **tag on the transaction** (set in its menu) wins. You can also tag a transaction as not for taxes.
2. For income, a row from a **taxable investment account** (dividends, interest and so on) goes by the feed's type.
3. Otherwise the **category's tax line** decides. Set it on the category under **Budget → Categories**.

Only categories you can see place rows. Transfers, excluded rows and loan or retirement accounts are never placed.
Retirement contributions show as "left out" so you can check them.

**CSV** exports the year, with the same rules as Reports.

## Collectibles sold

When collection items were sold in the year (see [Investments → Collections](investments.md#collections)), Taxes lists
each sale: the item, when it was bought and sold, the proceeds (what it sold for − selling costs), the cost, and the
gain. Under the proceeds are what it sold for and the selling costs, and under the cost what you paid and its other
costs (grading, shipping, sales tax: the item's cost lines and their receipts on Collections); on a phone both figures
sit under the item's name. Sales held a year or less are listed apart from those held over a year, each with a total,
because the IRS taxes long-term gains on collectibles (cards, coins and bullion included) at a rate of their own.
**CSV** under the list gives the same rows with the days held, what it sold for, selling costs, cost, other
costs and the cost with them. The list shows figures only; check them against
your records and forms.

## Paystubs

![Paystubs of a year with their deposits](../images/paystubs.webp)

Keep your own pay figures here. They are yours alone: nobody else in the household sees them, not even the owner.

- **Add a paystub**: drop a PDF. It is read in your browser; the figures are saved, not the file.
  Only figures are kept: this period, year to date, and the pay date.
- Lines are grouped like a stub: **Taxes**, **Before tax** (401(k), HSA, health, dental, vision, other pre-tax),
  **After tax** (Roth, life insurance, dues, loans…) and **Other pay** (imputed income, the employer's HSA
  money, untaxed reimbursements, whether gross pay counts them or they are paid on top). Empty lines hide behind "Show more lines". The dialog says when gross less
  the lines isn't exactly the net pay, so a misread shows before you save.
- **Split paychecks**: when the stub lists two accounts ("XXXXXX1234 1,000.00"), both parts are read into
  **Deposited to** and each part is matched to its own deposit. Add or fix the rows there if your stub doesn't
  print them. An account is recognized by the last digits in its name or mask.
- The page works out **deposit matches**: which bank deposit each paystub landed in (exact amount, within a few days
  of the pay date). Stubs older than your bank history here say so.
- **401(k)**: under each employer, how much went in this year against the year's limit, and when it is maxed
  (with the stub that reached it), so larger checks late in the year make sense. See [401(k) & HSA](#401k--hsa).
- Your stubs also feed the **cash-flow forecast** (Recurring → Forecast): your next paychecks, with the drop in January when
  the 401(k) starts over. Only you see it. See [Budget, bills and forecast](budget-bills-and-forecast.md#paychecks-ahead).
- **Year-to-date gaps** show any missing pay periods, and the page estimates your expected W-2 (Social Security
  wages stop at the year's wage base; pre-tax health, dental and vision come out of every wage box).
- **Copies are caught**: the same pay date and net pay is the same paystub, whatever the employer is called. A copy
  is refused when you save it, and skipped when you add PDFs or check Paperless. So uploading a stub that is also
  in Paperless is safe. Adding one file that is already here opens the saved stub to read it again (several at once are
  skipped), and so does the PDF
  of a stub saved with the wrong pay date or net pay (same pay period, gross and year to date): saving corrects it.

## Pay history

![Pay by year, with raises and take-home](../images/pay-history.webp)

Your pay over the years, from your own paystubs. Like them, it is yours alone.

- **Pay by year**: gross pay without reimbursements and what isn't paid out to you (imputed income, the employer's HSA
  money), split into regular pay (time off included), overtime and on-call, and bonuses, with the take-home. A year's total
  is its last stub's year to date, so a missing stub still counts. The current year is compared with the same time last year.
- **Raises**: each pay rate, the check it started on, and the change. A check that mixes the old and the new rate counts as
  the start of the new one. Salaried pay goes by the regular pay a check.
- **Bonuses**: bonuses, incentives, commissions and stipends by year, as your stubs name them. To plan the next one, see
  [Bonuses in Planning](planning.md#bonuses).
- **What made up a year**: every line of pay added up, and where it went (taxes, 401(k), health and HSA, take-home).
- Raises and bonuses come from a stub's **earnings lines**. For a stub saved without them, add its
  PDF again on the Paystubs page, several at once if you like: the lines are filled in and nothing is added twice. A Paperless stub gets them from its PDF too, or from **Read again from Paperless…**. A stub you typed in has none.

## 401(k) & HSA

![What's in the 401(k) so far, against the year's limit](../images/contributions.webp)

When you'll reach each yearly limit, this year and next, from your own paystubs. Like them, it is yours alone.

- **401(k)**: how much is in, when today's rate reaches the limit, and the rate that would reach it on the year's last
  check. The table compares today's rate with the whole percents around that one; type another under **Try** (a percent, or
  dollars a check). The limit is for your own money, pre-tax and Roth together: an employer's match doesn't count.
- **Count extra pay like the last year's**: bonuses and overtime your 401(k) took its percent of in the last year, on the
  same checks again. Turn it off to see the usual checks alone. A past bonus doesn't promise the next one.
- **HSA**: your money and your employer's together. Say whether your health plan covers only you or your family, and the
  limit shows. Next year counts your employer's money again if this year's stubs show it.
- **Your limits**: your birth year (optional) adds the catch-up: from 50 for a 401(k), more from 60 to 63, and from 55 for
  an HSA.
- The checks to come are your usual pay on your usual paydays; raises aren't guessed. A payday that falls on a holiday lands
  earlier, so a January 1 check counts in the year before; the page says what changes if your payroll dates it in January.
- What you put into an HSA outside your paychecks isn't on your stubs, so it isn't counted.
- The app shows what the numbers come to. What to choose is yours.

## Paperless-ngx (optional)

If you keep paystubs in Paperless-ngx, link your own Paperless account from the Paystubs page with a token
Paperless gives you. Then a check pulls up to 20 new documents with the paystub tag as drafts. Nothing is
saved until you review and save each one.

- The app asks Paperless from inside your home network, so an owner or admin chooses which addresses may be used:
  **Settings → Household → Paperless**. One that an owner or admin links themselves is added by itself; a member can link
  only an address on that list, and a link stops working when its address is taken off it.

- A paystub that came from Paperless has **Read again from Paperless…** in its menu: it reads the document again
  (useful after the reader improves) and shows the figures for review before anything changes.
- The token is stored encrypted and never shown again. Each person has their own link.
- The app only reads from Paperless; it never changes its documents.
- Paystubs are never sent to the AI.

## Tips

- Use the tax line on categories (for example Charitable gifts or Medical) once, and every year's summary
  comes out right.
- Check **Left out** on the Taxes page before filing, and fix anything in the wrong bucket.
- This is a helper, not tax advice. Confirm the totals against your forms.

---

## Under the hood

- Tax lines and placement: `src/lib/finance/tax.ts` (pure); CSV in `src/lib/finance/tax-csv.ts`;
  reads in `src/lib/data/taxes.ts`; export route `/api/taxes/export`.
- Collectibles sold: `soldInYear` in `src/lib/finance/collections.ts`, `getCollectiblesSold` in
  `src/lib/data/collections.ts`, CSV `collectiblesSoldCsv` (`/api/taxes/export?list=collectibles&year=`).
- Category tax lines: `categories.tax_line`. Transaction tags: `tax:<line>` / `tax:none`, set via
  `src/lib/actions/taxes.ts`.
- Paystubs: `paystubs` table (every read and action filters on `owner_user_id`; `deposit_split` holds a split
  paycheck), `src/lib/finance/paystubs.ts` (pure: deposits, copies, 401(k) limits in `PAYROLL_LIMITS`, the W-2),
  `src/lib/import/paystub.ts` (the reader). Source reference `file:<sha256>` or `paperless:<id>`.
  `PAYROLL_LIMITS` needs the new year's figures each fall: HSA limits come out in May, the wage base in October, the 401(k)
  limits in November. Until then the newest year's are used, and the 401(k) & HSA page says so.
- Pay history: `src/lib/finance/pay-history.ts` (pure: what a line of pay is, years, raises, bonuses), reads in
  `src/lib/data/pay-history.ts`. Earnings lines: `paystubs.earnings` (kept only when they add up to the gross pay).
- 401(k) & HSA: `src/lib/finance/contribution-plan.ts` (off the stubs) and `src/lib/finance/contributions.ts` (limits and
  pace, also in the browser), both pure; reads in `src/lib/data/contributions.ts`. Birth year and HSA coverage:
  `contribution_settings`, one row per person.
- Paperless client: `src/lib/paperless/client.ts` (server-only, GET requests only, redirects refused, 15 s timeout).
  Allowed servers: `households.paperless_addresses`, the rule in `src/lib/paperless/address.ts`.
  Token: `paperless_links`, AES-GCM with AAD `paperless-token:<userId>`, in backup `SECRETS`.
