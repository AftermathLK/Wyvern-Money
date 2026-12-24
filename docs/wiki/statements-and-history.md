# Statements and history

Two ways to trust your records: lock a statement once it matches the bank's, and see who or what changed a
transaction, and when.

## Reconcile a statement

**Accounts → Statements** (`/accounts/statements`; also in the Ctrl/Cmd+K palette) lists the checking, savings, cash
and credit card accounts you can see in the current scope, with their locked statements.

1. Click **Reconcile** on the account.
2. **Dates.** Type the closing date and press **Show these dates**. A first statement picks its own start (last full
   month to begin with). After that, a statement always starts the day after the last locked one closed, so that date
   is fixed. A skipped month simply belongs to the next statement.
3. **Balances.** Type the opening and closing balance as the statement prints them. For a card, what's owed is
   positive and a credit balance negative. After the first statement, the opening is the last one's closing
   balance and is filled in.
4. **Tick the transactions** the statement lists. Rows dated in the period start ticked. Two more lists sit below:
   - **Earlier, not in a locked statement**: rows up to 60 days before the period. A card statement may list a purchase
     on the day it was made, before its period starts.
   - **After the closing date**: rows up to 10 days after, posted late. Tick one only if the statement lists it.

   Pending transactions can't be ticked.
5. When **Difference** reads $0.00, click **Lock statement**.

A statement covers a year at most, can't close in the future, and must close after the last locked one.

## What a lock does

Locked transactions keep their **amount, date and account**, and can't be deleted.

- **Bank feeds.** A feed that later reports a different amount or date, or drops the transaction, doesn't change it.
  The transaction stays, and its History shows what the bank reported, marked *not applied*. A feed that re-issues it
  under a new id is matched to it, so it isn't added twice.
- **Imports.** **Undo** of an import with locked rows is refused: unlock the statement first.
- **Hand entries.** **Edit** keeps the account, direction, amount and date as they are; **Delete** is gone.
- **Merged feeds.** An account with locked statements can only be the account that stays in a merge. Unmerging leaves
  locked rows where they are and gives the feed copies. Making another feed the main one moves the statements with it.
- **Invert sign** is refused while the account has locked statements.
- Still open: category, payee, notes, tags, splits, transfer links, excluding, review.
- Deleting a manual account, or removing a connection, deletes its statements along with it. Both ask first.

**Unlock** is on the newest statement of each account only. Unlock the newer ones first to reach an older one. Anyone
who can edit the account can lock and unlock its statements.

## PDF statements in one click

PDF statements you've imported (see [Importing](importing.md#pdf-statements)) are listed under their account after its
last locked statement. **Lock** ticks the statement's own rows plus any other rows dated in its period that belong to no
other statement. If they come to its closing balance, it locks. If not, the reconcile view opens with the difference
showing.

Statements lock in order: a newer PDF waits until the older one is locked. A statement imported before Wyvern Money kept
its balances with the import opens at the closing balance of the statement right before it, as long as that one was
recorded and no month is missing between them.

**Reconcile it** opens the reconcile view for one that can't lock in one click: its balances weren't recorded when it was
imported, it doesn't start the day after the last locked statement, or its opening isn't that statement's closing
balance. When a statement doesn't say when it starts, the view starts it a month before its closing date; change the
dates if yours differ.

## History

Every transaction's menu has **History**. On a view-only row, open it from the eye button. It shows who or what
changed the transaction and when:

- a person, by name;
- the bank feed, an import or an alert email;
- an account merge;
- a rule, the AI categorizer, automatic transfer matching, or the app itself.

It covers the payee, category, amount, date, account, status, split, transfer, excluded, notes, tags and the lock.
Changes made at the same moment show together, newest first, up to the last 200. The bottom line says how the
transaction got here: from the bank feed, a file, a PDF statement, an alert email, or entered by hand (and by whom).

Who sees it: anyone who can see the transaction. Names follow what you may see. Another member's personal category
shows as *"Name's personal"*, and an account you can't open as *an account you can't see*.

## Under the hood

- Tables: `reconciliations` and `transaction_changes`, plus the column `transactions.reconciliation_id`, all in
  migration 0021.
  - `reconciliations`: account, `period_start`, `closing_date`, opening and closing balances in the stored sign,
    `import_batch_id` for a PDF, `locked_by_user_id`; unique per account and closing date.
  - `transaction_changes`: actor kind, user, field, old and new values as jsonb, and `held` for a bank change that
    wasn't applied.
  - Both tables are in backup `TABLES`, so a restore brings history back as it was and records nothing new.
  - "Export my data" lists the statements of the exported accounts and each transaction's history, with labels as
    the person may see them.
- Two triggers from migration 0021:
  - `dm_transaction_lock_guard` refuses deletes and amount, date or account changes on locked rows.
  - `dm_transaction_change_log` writes `transaction_changes`.
  - The app names the actor through the transaction-local setting `dm.actor`, using the helpers in
    `src/lib/db/actor.ts`: `setActor`, `asActor`, `quietHistory`, `movingLockedRows`, `allowLockedChanges`.
  - Without an actor, a change that sets `user_modified_at` is a person's; anything else is the system's.
  - `dm.lock = off` lets deliberate paths through: deleting a manual account or a connection, restore, and promote.
  - Split parts and held bank changes are logged by the app (`src/lib/finance/history-log.ts`).
- Code:
  - Math in `src/lib/finance/reconcile.ts` (plain): period rules, difference, pre-ticked rows, lock order.
  - Labels in `src/lib/finance/change-history.ts` (plain).
  - Reads in `src/lib/data/statements.ts` and `src/lib/data/history.ts` (cron-safe).
  - Actions in `src/lib/actions/statements.ts` and `src/lib/actions/history.ts`.
- A lock is refused unless opening + ticked = closing to the cent and the statement follows the last one.
- The transaction status `reconciled` (an import confirming an alert email's row) has nothing to do with locking.
- The books check confirms:
  - every locked statement adds up, and statements follow each other;
  - locked rows are posted and sit in their statement's account, never a merged feed;
  - each person's Statements tab shows only accounts they can see, with all their statements.
