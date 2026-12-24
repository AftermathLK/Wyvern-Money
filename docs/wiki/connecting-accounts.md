# Connecting accounts

Open **Accounts**. Accounts are grouped by type, and the **Providers** cards at the bottom show what is connected.

## Ways to get data in

![Accounts by type, with their connections beside them](../images/accounts.webp)

| Source | What it gives | Setup |
| --- | --- | --- |
| **Plaid** | Banks, cards, loans and investments through Plaid Link | The owner or an admin saves Plaid keys under Providers → Plaid, then each person connects a bank with **Connect**. |
| **SimpleFIN Bridge** | Banks and cards, balances and transactions | Create a SimpleFIN Bridge setup token, then paste it into **Providers → SimpleFIN Bridge**. No server keys needed. |
| **SnapTrade** | Brokerages and crypto exchanges: accounts, holdings and transactions | Save SnapTrade keys under Providers → SnapTrade, then **Connect and import**. A personal key belongs to one person: see below. Commercial-key users open "Using commercial keys?" first. |
| **Manual** | Anything you track by hand: a house, a car loan, cash | **Add account** → Manual. You type the balance and update it when you like. |
| **Email alerts** | Purchases, payments and statement balances from a bank's alert emails, for a card the services above can't reach (Synchrony today) | A mailbox just for alerts, linked under **Import → Email alerts**. See [Email alerts](email-alerts.md). |

**Teller** was retired in July 2026 when its service shut down. It is no longer offered for new
connections. If an older Teller connection stops syncing, connect the same bank again through SimpleFIN or
Plaid.

**A personal SnapTrade key opens one person's brokerages**, whoever presses Connect. So when you save one, the app asks whose SnapTrade account
it is (if the household has more than one member), and only that person can connect with it. To change the person, type the key
again. Someone else's brokerage can be added by linking it in that person's SnapTrade account and sharing it, or with commercial keys, where
everyone has their own user ID and secret.

Syncs run on a schedule (by default every six hours, a few minutes past the hour) and you can press
**Sync now** on a connection. SimpleFIN has a daily request limit, so don't press it repeatedly.

## Connection health

Each connection shows a status. Read it as follows:

- **Needs sign-in**: the bank wants you to sign in again. Press **Sign in again** on that connection and follow the bank's prompt. Scheduled syncs
  keep trying it, every time for two days and then once a day: if the problem was at the bank's end it comes back by itself, and you get a notice.
- **Stale**: no successful sync for 72 hours. Press **Sync now**; if it keeps failing, reconnect.
- **Failing**: the last sync failed, but one succeeded within 72 hours. Often a short network problem.
- **Paused**: switched off by you.

Once a bank that had stopped updating works again, the next sync fetches what that account missed: up to about 88
days back through SimpleFIN, up to when it stopped through SnapTrade.

Sometimes a bank sends SimpleFIN something that isn't a number, or leaves a balance out. Only that transaction or account is
skipped; everything else on the connection still updates. The connection's **Sync history** names what was left out, and
each sync tries it again.

Wyvern Money connects only to SimpleFIN's own servers (`simplefin.org`): a setup token from anywhere else is refused.
A SimpleFIN setup token works only once. If the app couldn't save the new connection, press connect again with the same
token within half an hour: it still works.

Accounts from a CSV or PDF import are considered stale after 35 days without new data.
See [Troubleshooting](troubleshooting.md#stale-data-and-re-linking).

## Account settings

Open an account's **⋯** menu and choose **Settings…** to:

- **Rename** it, and set its type (checking, savings, cash, credit card, investment, retirement, loan,
  real estate, other). The type decides how it counts in net worth and budgets. Changing an account you keep by hand from
  something you own to something you owe (a car loan first added as an asset, say) makes its balance count as owed, on past days
  too; the dialog says so before you save. One with holdings can't become a debt, and one with locked statements needs them
  unlocked first.
- **Count in cash flow**: whether its money in and out counts as income and spending on Overview, Budget and
  Reports, and waits in the review queue. Investment and retirement accounts (401(k), IRA, HSA, brokerage) start off:
  their buys, sells, dividends and reinvestments aren't everyday money (a reinvested dividend would read as income and
  as spending at once). Turn it on for one you spend from, such as an HSA with a debit card, or off for any other
  account. It changes nothing else: net worth, Investments and Taxes count the account either way, and Transactions
  still lists its rows behind **Show … not in cash flow** (or when you pick the account in the filter). Accounts left
  out carry a *Not in cash flow* tag in the list. An account in another currency never counts (see below).
- **Invert sign** if the bank reports balances with the opposite sign (for example a HELOC shown as
  positive when you owe on it).
- **Archive** it: it leaves net worth and lists. Restore it from the archived section of **Accounts**.

The same menu has **Sharing & access** (see below) and **Hide from lists** / **Show in lists**. Hiding
takes an account out of lists and pickers, but it still counts in net worth. Only the owner can change
sharing, cash flow, hide, archive or delete an account.

## Accounts in another currency

The household has one currency (**Settings → Household → Currency**), and every total is in it: net worth, cash flow, budgets, reports,
goals, taxes and Investments. A bank account in another currency is **left out of all of them**, because the app has no exchange rates and
€100 isn't $100. It is still there:

- **Accounts** shows it in its own currency with an *EUR: not in totals* tag, and pages with totals say which accounts they leave out.
- **Transactions** lists its rows behind **Show … not in cash flow**, or when you pick the account. The three figures at the top never add
  two currencies up.
- **Recurring** shows its bills in their own currency, without counting them in the totals; the forecast draws the account on its own. Bills on no account, your paychecks and your alert
  line are in the household's currency, so they never land in it; there the alert only warns before an overdraft.
- A goal can't follow it, and a transfer to or from it isn't paired by itself.

Accounts you keep by hand are in the household's currency. An owner or admin can change it: those accounts, and the budgets and
goals, then read in the new one with the **same numbers** (nothing is converted). Collection items that follow market prices need a
household in US dollars, so unlink them first. RentCast home values work only in US dollars too.

## Merged duplicate feeds

Sometimes two connections report the same account, for example a bank via SimpleFIN and via Plaid, or a
brokerage via SnapTrade and SimpleFIN. You will see a suggestion on **Accounts**.

1. Press **Review & merge** on the suggestion.
2. Choose the **kept** account (the one that will show in lists) and tick the copies to fold into it.
3. **Merge**. The copies stay as hidden *sources* and keep syncing, so their transactions land in the kept
   account, and a transaction that both feeds report appears once.

Changed your mind? The *Also from…* line under the kept account has a ⋯ menu: **Show this copy instead** swaps which account
is kept, **Unmerge** gives a source its own rows back. **Not duplicates** on the suggestion itself stops it. If two copies show *different*
balances on the same day, the app warns you: they are probably different accounts (for example two cards
with the same name and last digits). Mark them **Not duplicates** and rename them.

Different balances from *different dates* are normal for copies of one account. Synchrony store cards are the
usual case: each store's login shows every Synchrony card you have, so one card can arrive once per store you
linked, each copy stuck at the day its link last updated. Merge those; until you do, net worth counts the card once
per copy.

**Show this copy instead**, and removing the connection of the account shown, hand everything to the copy that takes over: the
transactions and balances, and also what you typed or linked yourself (name, sharing, cash flow choice, a card's limit and closing
day, a debt's rate and payment, goals, saved reports, retirement plans, planned bonuses, rules and recurring bills). When a
connection is removed, its file imports move along too, so they can still be undone.

Merging needs the owner of every account involved.

### How merging tells one purchase from two

Banks rarely word a purchase the same way, so the amount and the date decide: the same amount within three days is one transaction. The
name speaks up only when it clearly says somebody else:

- **The same day, different names** ("Walmart" and "WM Supercenter"): one transaction. Its **History** says what the other copy calls it.
- **A day or more apart, different names** ("Example Books", then "Shell Oil"): two transactions, since each bank may have missed one. Once two
  names have turned out to be one store on this account (matched on one day, or apart like this at two different amounts), they are recognized on
  other days too.

The message after a merge tells you how many of each there were. If one purchase is now there twice, exclude one of them.

When one bank takes a transaction back that the other still reports, it stays, in the other bank's words. The same goes for undoing an import or
deleting an entry of yours that a bank reported as well.

**Unmerge** gives a copy its own transactions back in its own bank's words and dates, and takes the balances it brought out of the account it was merged into. Categories and notes you added while they were merged
go along, except on a transaction the two banks name differently.

A merged copy is never open to more people than the account it is merged into. When that account is personal, or becomes personal, the
copy is too, so unmerging it later shows nobody the notes and categories you added meanwhile. Someone the account isn't shared with
can't open the copy either, and someone who may only view the account can only view the copy. Share the separate account again if
others should see it.

## Sharing: personal and shared accounts

Every account has one of two visibilities:

- **Personal**: only you see it. Members and admins don't.
- **Shared**: every member of the household has access at a level you choose:
  - **Editor**: can categorize, split, tag, set transfer links and sync.
  - **Viewer**: can read the account and its transactions.

One connection can hold both kinds. Another member who sees one of its shared accounts sees that the connection synced, when, and whether it
worked, not how many accounts or transactions it brought in or what the bank said. Plaid's check for a bank you already linked mentions
someone else's link only when you can see one of its accounts, so ask each other before linking the same bank twice.

To change it: account **⋯** → **Sharing** (owner only). Changing an account's visibility never deletes data.

## Manual accounts and balances

Manual accounts show a balance you set. Choose **Update value…** in the account's **⋯** menu. Then:

- Real estate and investments use the balance you enter (investments can also take holdings; see
  [Investments](investments.md)).
- For an overdrawn account, enter the balance with a minus. For a card or loan, enter what you owe; a minus there is
  a credit balance (you overpaid, so they owe you). The **±** button switches the sign when your phone's number pad
  has no minus, and the line under the box says what the minus means.
- Each balance you enter is kept as a dated record, so net worth history can use it.
- For a house, see [Home values](home-values.md).

To record a payment or purchase in a manual account, use **Add transaction** on **Transactions** (see
[Overview and transactions](overview-and-transactions.md#adding-a-transaction-by-hand)).

---

## Under the hood

- Provider adapters: `src/lib/providers/{plaid,simplefin,snaptrade,manual,demo}/`; metadata in
  `src/lib/providers/meta.ts`. Nothing outside a provider folder imports its SDK. The `teller/` folder is a
  stub that fails syncs with a message to reconnect.
- Secrets: provider configs and per-connection credentials are AES-256-GCM encrypted with `APP_ENCRYPTION_KEY`.
- Sync engine: `src/lib/providers/sync-engine.ts`; scheduling in `src/lib/cron/scheduler.ts` (`SYNC_CRON`,
  default `23 */6 * * *`). A network failure is retried once, five minutes later.
- Another currency: `foreign` on `listAccessibleAccounts` (`src/lib/auth/access.ts`), the rule in `src/lib/finance/cash-flow.ts`, the setting in
  `src/lib/finance/household-currency.ts` (migration 0037 brought hand-kept accounts of older versions along).
- Which transactions two feeds share: `src/lib/finance/feed-match.ts`; each feed's own wording is kept in `transaction_aliases.reported`.
- Merged feeds: `src/lib/finance/merge.ts`; the `accounts.merged_into_id` column and `transaction_aliases`
  table. Locks: `lockAccountGroups` (per-household advisory lock).
- Sharing: `account_members` (`access_level` owner/editor/viewer) and `accounts.visibility`
  (`personal`/`shared`); access SQL in `src/lib/auth/access.ts`.
