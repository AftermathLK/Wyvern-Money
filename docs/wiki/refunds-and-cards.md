# Refunds and cards

Two pages for money that's owed: refunds a store owes you, and what your credit cards owe.

## Refunds

Returned something, or had an order or a flight cancelled? Mark the charge so the refund isn't forgotten.

1. On **Transactions**, open the charge's menu and choose **Expect a refund…**.
2. Enter how much should come back (all of it, or part) and by when (two weeks out to start with), and a note if you like.
3. **Expect it.** The charge shows a **Refund due** badge.

**Transactions → Refunds** (`/transactions/refunds`; the button beside Review one by one, also in the Ctrl/Cmd+K palette)
lists them:

- **May have come back**: a deposit into the *same account*, from the same place or for the exact amount, from the day of
  the charge until 60 days after the due date. Click **This is it** to settle the refund with it. Nothing is settled
  without that click, and one deposit settles only one refund.
- A refund past its date with nothing back is marked late.
- The menu has **Change amount or date…**, **Got it back another way…** (cash, a gift card, another account: type what
  came back and when), **No longer expected** and **Stop tracking**.
- **Settled** lists the last year's, back or dropped, with **Reopen**.

Who sees a refund: everyone who can see the charge's account. Only people who can edit that account can change it, and
only the person who marked it gets its alerts (see [Notifications](notifications.md)). The cash-flow forecast counts
expected refunds only when you switch **Expected refunds** on (see [Budget, bills and forecast](budget-bills-and-forecast.md#cash-flow-forecast)).

When a pending charge posts, or two feeds of one account are merged, the refund moves with it.

## Cards

**Accounts → Cards** (`/accounts/cards`) shows every credit card you can see in the current scope.

- **Card use**: what each card owes out of its limit, and all of them together. The limit comes from the bank when its
  feed sends one (Plaid does, SimpleFIN doesn't). Otherwise click the card's pencil and type it in. A card without a limit
  is listed but left out of the percentage.
- **Statement closes**: the day the statement closes, and the next one. It's read from the PDF statements you've imported
  for the card (the most common closing day of the last 12). Without one, type the day with the pencil. The balance
  on that day is the one the statement shows, which is usually the one reported to credit bureaus.
- **Are your cards covered?**: your checking, savings and cash against what the cards owe, and how many days of your usual
  spending (the last 90 days, card purchases included, transfers left out) the cash left over would cover.

Everything on a card comes from the card itself (its balance, its limit, its statements), so two people who share a card
see the same figures. Typed limits and closing days belong to the card: anyone who can edit it can set them, and
everyone who sees it sees them. Facts only: nothing here is advice.

---

## Under the hood

- Refunds: table `expected_refunds` (one per charge, a deposit settles at most one; in household backups and "Export my
  data" on the exported charges). Math in `src/lib/finance/refunds.ts` (plain: suggestions, late, the forecast day, what
  a person typed), reads in `src/lib/data/refunds.ts` (cron-safe), actions in `src/lib/actions/refunds.ts`, the carry
  in `src/lib/finance/refund-carry.ts` (sync engine and merge).
- Cards: `src/lib/finance/cards.ts` (plain), `src/lib/data/cards.ts` (cron-safe), `saveCardDetailsAction` in
  `src/lib/actions/cards.ts`. Typed details live in `accounts.metadata.card` (no table; backups carry them).
- The books check confirms each refund is settled once, on its charge's account; forecast refunds count once and only when
  asked; card totals and the cash buffer add up; a shared card shows every member the same figures.
