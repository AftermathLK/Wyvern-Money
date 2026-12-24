# Investments

**Investments** (`/investments`) shows every investment, retirement and brokerage account you can see, with
holdings grouped by ticker across accounts. The **Collections** tab beside it keeps cards, coins, bullion and other
things you hold as an investment (see [Collections](#collections)).

These accounts' buys, sells, dividends and reinvestments don't count as income or spending on Overview, Budget and
Reports, and don't wait for review: an investment or retirement account is left out of cash flow unless its owner
turns it in (the account's **Settings…**). Their rows are still on **Transactions**, behind **Show … not in cash
flow**.

## What you see

![Investments: value, money added, and the same money in an index fund](../images/investments.webp)

- **Performance card** at the top. Pick the period with the buttons: **1m**, **3m**, **YTD**, **1Y** (the default)
  or **All**.
  - *Growth* is price moves on what you held, plus income and fees.
  - *Money added* is deposits and withdrawals. Money that arrived without being reported still counts as added.
  - *Return* uses the Modified Dietz method, which weighs money by how long it was invested. It's annualized only
    for periods over one year. When tracking began during the period, the return starts with it: until there's a
    year of history, 1Y and All show the same figures.
  - Start value + money added + growth = end value, to the cent.
  - An account first recorded during the period starts at its first balance ("tracked since"), not as growth. One that was empty at
    first is drawn from its first day too; only the return waits for the first money in.
  - **Compare with** (beside the chart): what the same money would have become in a fund instead. The start value
    and every dollar added or taken out go into the fund on the same days, at that day's closing price, with its
    dividends reinvested. Choices: **S&P 500** (VOO, the default), **US stock market** (VTI), **World stocks** (VT),
    **US bonds** (BND), **60/40 stocks and bonds** (VTI and BND, brought back to 60/40 every day), or **Nothing**.
    - The orange line is that fund's value; *In S&P 500* is where it ends, and *Yours compared* is your value
      minus it, with both returns worked out the same way.
    - The fund's own costs are inside its prices. Taxes and trading costs aren't counted on either side.
    - Both sides are compared at the fund's newest close: on a weekend that's Friday's, and the row says so.
    - *Its prices arrive with the next quote refresh*: the fund's history hasn't been fetched yet (press
      **Refresh** or wait for the next scheduled one). *Its prices here start …*: the fund's history is shorter
      than the period; pick a shorter one.
    - If more was taken out than the fund would have held, the note gives the day it ran out.
- **Holdings** with market value, cost basis, unrealized gain, day change, and a small price trend.
  Expand a holding to see each account's position and its tax lots.
- **Asset classes** donut and sector bars. Click a slice to filter the table.
- **Target mix**: the share you want in each asset class, and the dollars that would bring you there.
  - Two targets: the **family's**, which the Family scope uses and any member can change, and **your own**, which
    All and Personal use and only you see. **Set a target** starts from today's mix, rounded to whole percents.
  - The shares must add up to exactly 100% (up to two decimals each). *A class counts as off* once it's further than
    that many percentage points from its target (5 to start with: a 60% target is off below 55% or above 65%).
  - **Buy and sell**: what to buy and sell in each class to land exactly on the target. The buys and the sales are
    equal, to the cent.
  - **Add money only**: type what you'll put in. It goes to the classes below target, in proportion to how far below
    each is, and nothing is sold. *After* is each share once it's in. The card also says about how much money, added
    this way, would bring every class to its target (**Use that** fills it in); a class you hold with no share in the
    target can't get there by adding alone.
  - It works by asset class: you pick the funds and the accounts. Selling in a taxable account can mean tax on the
    gains; inside a 401(k) or IRA it doesn't. A fund that holds several kinds (a target-date or balanced fund) counts in
    the one class it's sorted into. Accounts that report only a balance, without holdings, aren't in the mix.
  - Click a class to filter the holdings below.
- **Fund costs**: what the funds you hold charge each year (their *expense ratio*), and what that takes over time.
  - *Average fund cost* is the funds' cost weighted by how much is in each; *A year* is that in dollars at today's values.
  - *Over 10, 20 and 30 years*: what the costs take from today's value growing at the rate you type (6% a year before
    costs to start with), nothing more added: the costs themselves plus what that money would have earned. The share of
    the end value they take doesn't depend on the growth.
  - Costs come from Yahoo's fund profiles, checked once a month. A fund Yahoo has no cost for (a 401(k) fund without a
    ticker, say) shows *Not known* and is left out of the figures until you type its cost with the pencil: it's on the
    fund's fact sheet, or your plan's fee disclosure. A typed cost wins over Yahoo's; **Use Yahoo's** goes back.
  - Typing needs edit access on the account (a viewer sees the costs but can't change them). A fund held in several
    accounts gets the cost on each one you can change.
  - Stocks, bonds, crypto and cash have no fund cost. A fund's cost comes out of its price, so Performance's returns are
    already after it.
- **Dividends**: what the shares you hold now pay in a year, and when they next go ex-dividend.
  - *A year* is each security's newest year of payments × the shares held today: its last 4 payments if it pays
    quarterly, its last 12 if monthly, its last 2 if twice a year; otherwise what it paid in the last 12 months.
  - *Yield* is that ÷ today's value; *Yield on cost* ÷ what you paid (holdings that report a cost). Holdings that paid
    nothing count in both, at nothing.
  - *Next ex-dividend* is estimated from each security's own schedule (a year after its payment a year ago): own the shares
    before that day to get the payment. Funds announce the date only days ahead, so it's "about". A date that has passed
    without the payment showing yet says *due*.
  - The payments come with the daily prices from Yahoo. Cash and money market funds pay interest daily, which isn't listed
    as dividends, so they aren't counted; a holding without a ticker, or with less than a year of prices and dividends here, is
    left out and named under the table (a fund held before dividends were kept gets its past year with the next price update). A mutual fund's year-end capital gains may be listed among its dividends.

## Prices

- Prices come from Yahoo Finance and refresh on weekdays three times a day. **Refresh** updates them now
  (one refresh a minute at most per household).
- Crypto appears under its own class.
- If a price can't be fetched, the last good price stays and the ticker is listed in the refresh message.
- A quote is used only when it is in the holding's own currency. An account in another currency than the household's isn't on this page
  (see [Connecting accounts](connecting-accounts.md#accounts-in-another-currency)).
- Quotes change the **value on this page only**. Balances and net worth keep what the institution reported.

## Manual holdings

For a manual investment account (or to correct a holding):

- **Add a lot**: a quantity, a price and a date. The account's balance becomes the sum of its holdings.
- **Set price by hand**: overrides the quote for that holding. Clear the hand price to go back to quotes.
- Delete a lot to remove it.

Cash in a brokerage counts at $1 per unit and is never looked up.

## Collections

![A collection of coins, bullion and cards with cost, worth and gain](../images/collections.webp)

**Investments → Collections** (`/investments/collections`) keeps trading cards, sealed product, coins, bullion and
anything else held as an investment. Each collection is an account of its own (under *Property & other assets* on
Accounts), so it counts in net worth, and **Only me** or **The household** works as for any account.

- **New collection**: a name and who sees it.
- **Add item**: the kind, name, set (series or maker for coins), number, condition or grade, quantity, the date bought,
  what all of them cost and the other costs (shipping, grading, sales tax). **Worth today** is what you think they're
  worth now (empty = what they cost). Change it when the price moves: earlier days keep the worth they had.
- **Graded slabs**: pick **Graded by** (PSA, CGC, Beckett, SGC, PCGS, NGC or another grader) and type the **Cert
  number**, or press the scan button beside it and take a photo of the label: its barcode is read on your device
  (Android's browser reads it itself; other phones and computers use a reader served by Wyvern Money, nothing from
  elsewhere). A slab is one item, so its quantity is 1, and the same cert can't be held twice in collections you can
  see. **Fill in from PSA** fills the card, set, number and grade from PSA's cert lookup, once an owner or admin has
  added the household's free PSA key (*Settings → Household → Graded cards*; 100 lookups a day, and only the cert
  number is sent). Other graders have no lookup Wyvern Money can use: **Check it on …'s site** opens the cert's page
  for PSA, CGC and PCGS. A slab's worth stays typed in (or linked to the raw card's price, which is a guide only).
- **Find a card** (new items): type the card's name, or the number printed at its bottom with the set's count
  (*136/189*), or for Magic the set code and number (*MOM 123*), and pick it from the pictures: the item is filled in
  and its worth follows that printing's market price (**Don't link it** keeps your own worth). Pokémon TCG Pocket's
  cards (a phone game) aren't listed.
- **From a photo** (new items): take a photo of the card, or pick one. Your phone or computer reads it (the same
  on-device reader as cost receipts; it takes a few seconds and shows how far it got), and only the name, the number and
  the set code it read are sent to TCGdex or Scryfall. The photo itself stays on your device. The matches show as
  pictures beside your photo, with the one that fits best outlined; tap one to see it large beside your photo, then
  **Use** it. Nothing is picked for you. For the best read, hold the card flat and fill most of the photo with it, in
  good light without glare on the number at the bottom; a slight tilt is turned straight. When the name or number
  wasn't read, type it and press **Find**. **Ask the AI** appears beside the matches only when it's turned on under
  *Rules & Learning → AI → Identify cards from photos* (off by default, and it needs an AI model that reads images):
  the same photo is shrunk on your device and sent once to the household's AI endpoint, which suggests a name and
  number for the search; the photo isn't kept.
- **Market price** (US-dollar households): **Link to a market price…** finds a Pokémon card (TCGdex, which carries
  TCGplayer's market price, else Cardmarket's in euros at the day's rate) or a Magic card (Scryfall) by its name and
  number, and you pick the printing (normal, reverse holo, foil…). Gold, silver, platinum and palladium are priced by
  weight: the weight of one (troy ounces or grams) × its purity (0.999, 90% or 916.7) × the day's price per ounce, from
  the COMEX/NYMEX front-month futures, which track spot closely. A dealer's premium or a coin's collector value isn't in
  it. With **Its worth follows the market price** on, the worth is the price of one × the quantity and is updated once
  a day (a move under 1% or under 10¢ isn't recorded); off, the price is shown beside your own worth. Only the name and
  number you type are sent to TCGdex or Scryfall, never anything about you or the collection. Anything else (graded
  slabs, sealed product, other games) stays typed in: eBay, TCGplayer and other sites aren't read.
- **Tell me when one is worth**: at or above and/or below a price of one. Each person sets their own on any item they
  can see, and nobody else sees it. One notice each time the daily price crosses it (*Settings → Notifications →
  Collection prices*).
- **Other costs** as lines: **Add a cost** for each bill (grading, postage, sales tax) with its date and amount, or
  **Read a receipt…**: a photo or PDF of the receipt is read on your device (a USPS label becomes *Shipping (USPS)*, a
  PSA invoice *Grading (PSA)*), the date, what it was for and the total are filled in, and you check them before
  saving. The receipt is attached to the line (photos shrunk and their location data removed). Nothing is sent
  anywhere to be read, and no AI is involved. With lines, the item's other costs are their sum, and a total you typed
  before stays as a line of its own.
- **Photos**: up to 10 per item, JPEG. They're shrunk and their location data removed before they leave the device, and
  they're kept on the server next to the receipts.
- **The purchase**: link the transaction that paid for it, and that transaction's receipts show on the item. The
  choices are charges within 30 days of the purchase in accounts you can see; transfers between your own accounts
  aren't offered.
- **Mark as sold…**: the date, the price and the selling costs (platform fees, shipping). Selling costs can be lines
  with receipts too (an eBay fee, the postage to the buyer). Selling part of a quantity splits the item in two: the sold
  part takes its share of the cost, each cost line and the worth, to the cent, and the rest keeps the photos (a
  receipt stays shared by both). Link the sale's deposit the same way. **Not sold after all** undoes a sale and removes
  its selling cost lines.

The figures:

- *Worth*: what the items held are worth today. *Cost*: what they cost with their other costs. *Gain if sold at worth*:
  worth − cost.
- *Gain* on a sale = price − selling costs − cost − other costs. *Held over a year* means sold after the first
  anniversary of the purchase (an item bought on February 29 reaches it on February 28).
- The collection's balance on any day is what its items were worth that day, and a sold item leaves it on the day it
  sold, so the net-worth chart shows the collection as it was.

The balance can't be typed on Accounts, since it's always the items' worth: **Open collection** in the account's menu
goes to it. Prices are fetched at 22:50 UTC (*Settings → System → Collection prices*, which can also run it now) and a
price more than four days old isn't used. Deleting the account deletes its items and their photos. Sales also appear on Taxes under
[Collectibles sold](taxes-and-paystubs.md#collectibles-sold).

## Tips

- If a gain looks absurd (for example +9,000%), the cost basis is probably missing or per-share. Check the lot
  in the account's holdings and fix it by hand.
- Use **All** for the long view; use **YTD** for taxes.
- A 401(k) connected recently starts its history on the day it was linked. Its old quarterly statements can fill in
  the years before: see [Importing → Retirement plan statements](importing.md#retirement-plan-statements-401k).
- *Not on Yahoo* after **Refresh quotes**, or in the quotes job on *Settings → System*, is not an error: a retirement plan's
  own fund code or a bank's cash sweep has no public price. Such a holding keeps the price its institution reports, without a
  change for the day or dividends. A fund's yearly cost can be typed on the *Fund costs* card (see [What you see](#what-you-see)).
- Two copies of one brokerage show the holdings twice: merge them (see [Connecting accounts](connecting-accounts.md#merged-duplicate-feeds)).

---

## Under the hood

- Holdings and lots: `src/lib/finance/investments.ts`; quotes: `src/lib/market/quotes.ts` (the only file that
  imports `yahoo-finance2`). `quoteSymbol(ticker, securityType)` in `src/lib/market/symbols.ts` maps crypto (`BTC-USD`)
  and share classes (`BRK.B`, and `BRKB` as some brokers write it → `BRK-B`).
- Cache: `security_prices` (global, no user data), `security_price_history` (daily closes) and
  `security_dividends` (dividends by ex-date), none of them in backups. Refresh job: `QUOTES_CRON` (default
  `15 10,13,17 * * 1-5`). Held symbols keep 400 days of closes; the comparison funds (VOO, VTI, VT, BND) about ten years.
- Market comparison: `src/lib/finance/benchmarks.ts` (total-return index, the 60/40 blend, the comparison); the
  history plan and Yahoo's dividends and splits: `src/lib/market/history.ts`.
- Performance math: `src/lib/finance/performance.ts`; reads `src/lib/data/performance.ts`. Daily snapshots in
  `holding_snapshots`.
- Fund costs: Yahoo's in `security_prices.raw.expensePpm`, typed ones in `holdings.expense_ratio_ppm` (in household
  backups and "Export my data"), both in parts per million of the value a year (0.03% = 300); math in
  `src/lib/finance/fund-fees.ts`.
- Dividends: per-share payments by ex-date in `security_dividends` (market data, not in backups); math in
  `src/lib/finance/dividends.ts`. Nothing new is stored.
- Collections: manual `other_asset` accounts with `metadata.collection`; items in `collection_items` and photos in
  `collection_photos` (rows in household backups and "Export my data"; the files sit in the receipts folder, outside
  the backup). Math in `src/lib/finance/collections.ts`, the balance history in `src/lib/finance/collection-balance.ts`,
  reads in `src/lib/data/collections.ts`. Scanning: grader and cert on `collection_items`, the household's PSA key and
  the day's lookups in `collection_settings` (in backups, the key decrypted inside the encrypted file like the other
  keys), rules in `src/lib/finance/card-scan.ts`, PSA in `src/lib/market/psa.ts`, label barcodes in
  `src/lib/import/barcode.ts`. A card photo is read in `src/lib/import/card-ocr.ts` (in the browser) and
  `src/lib/finance/card-text.ts`; catalog pictures pass through `/api/card-images` (`src/lib/finance/card-images.ts`);
  the AI's read is `src/lib/ai/card-photo.ts`.
- Target mix: `investment_targets` (one family row per household, one per person; in household backups and in
  "Export my data"); math in `src/lib/finance/target-mix.ts`, reads in `src/lib/data/target-mix.ts`. Shares are
  basis points (100% = 10,000), and the dollars are split by largest remainder, so they add up to the cent.
