# Email alerts

Some banks block Plaid and SimpleFIN (Synchrony store cards, for example). Most of them can still email
you when a payment posts, a statement is ready or, if you turn it on, when the card is used. Wyvern Money
can read those alert emails from a mailbox you set aside for them and record what they say: a free
fallback that keeps such a card close to current between statement imports.

Open **Import → Email alerts**. Everything on this page is yours alone: your inbox, your cards and your
emails. Other members never see them, whatever their role.

## What it reads today

| Bank | Mail from | Alerts it understands |
| --- | --- | --- |
| Synchrony | `servicing.synchrony.com`, `mail.synchronybank.com` | Payment processed, monthly statement ready, purchase and refund alerts |

Mail from `emails.synchrony.com` is marketing and is skipped. Reminders ("Automatic payment coming up",
"You scheduled a payment", due-date changes) are left alone: the "payment has processed" email records
the payment once it happens.

An email about a purchase isn't always a purchase. A **declined** one is left alone: no money moved. So is one that asks
whether a charge was yours ("Did you make this purchase?", suspicious or unusual charges): if it was, add it by hand or
import the statement. When only the text of an ordinary-looking alert asks that, or the email is about a cancelled,
reversed or disputed charge, it shows as **Couldn't read** and you get the usual notification.

## Set up a mailbox for alerts

Use a new mailbox just for bank alerts, not your own. Wyvern Money then never sees your personal mail,
and the bank keeps the address it already has.

1. **Create the mailbox.** A free Gmail account works, for example `yourname.bankalerts@gmail.com`. Use a service that checks
   who really sent an email and notes it on each one: Gmail, Outlook, iCloud and Fastmail do. Wyvern Money goes by that note,
   and a mail server of your own that writes none would let a forged one through.
2. **Turn on 2-Step Verification** in that account, then create an **app password**
   (Google Account → Security → 2-Step Verification → App passwords). Wyvern Money signs in with the app
   password, never with the account's real password. iCloud, Fastmail and Yahoo have app passwords too.
3. **Forward only the bank's mail to it.** In your *own* mailbox:
   - Add the new address as a forwarding address (Gmail: **Settings → See all settings → Forwarding and
     POP/IMAP → Add a forwarding address**). Gmail emails a confirmation code to the new mailbox: sign in
     there and enter it.
   - Create a filter that forwards the bank's mail, for Synchrony:
     `from:(synchrony.com OR synchronybank.com)` → **Forward it to** the new address.
4. **Turn the alerts on** in the bank's app or website: payments and statements, and purchases where the
   bank offers them.

Forwarding keeps the bank's signature on the email, which is how Wyvern Money knows it really came from
the bank (see [Under the hood](#under-the-hood)).

## Link the inbox

1. On **Import → Email alerts**, press **Set up an alerts inbox**. (**How to set it up** below it repeats
   the mailbox steps above.)
2. Pick the service (Gmail, iCloud Mail, Fastmail, Yahoo Mail, or Other for any IMAP server), then enter
   the mailbox address and the app password. Leave the port at 993 and the folder at `INBOX` unless your
   mail service says otherwise. Gmail shows app passwords in groups of four letters: the spaces don't
   matter.
3. Press **Sign in and save**. Wyvern Money signs in once to check the details before it keeps them; a
   wrong password or server is refused straight away with the reason.

The first check reads the last 60 days of mail, then only what is new. The inbox is checked every 15
minutes while **Every 15 min** is on; **Check now** checks at once. Wyvern Money opens the mailbox
read-only: it never deletes, moves, marks or sends anything.

To change the app password or server, use the gear (**Inbox settings**); leave the password empty to keep
the saved one. **Unlink** there forgets the inbox and its password; what was already recorded stays.
Turning **Every 15 min** off pauses the checks.

## Cards

When an alert for a card arrives for the first time, the card appears under **Cards** (for example
"Synchrony ····1234") and you get a notification. Its alerts wait until you choose where they go:

- **An existing account**: a manual credit card (or checking, savings or cash) account you can edit.
  Synced accounts aren't offered: they already get these transactions from their bank.
- **New card account…**: creates a manual credit card account for it. Choose who sees it (just you or the
  household) and, if you know it, what the card owes today. Leave that empty and the next statement email
  sets it.
- **Not yet (alerts wait)**: nothing is recorded until you choose.

A card's **⋯** menu has **Leave this card's alerts alone** (a card you don't track; its waiting alerts are
set aside) and, afterwards, **Read this card's alerts again**.

## What gets recorded

| Alert | Becomes |
| --- | --- |
| Purchase | A transaction leaving the card's account, named after the merchant in the email |
| Payment processed | A payment into the card's account ("Synchrony payment received") |
| Refund or credit | Money back into the card's account |
| Statement ready | The card's balance on the day the statement closed (what it owed then) |

These transactions carry a small envelope icon on **Transactions** ("From an email alert"). Rules and
merchant memory categorize them like any other, and a card payment pairs with the checking account it
came from as a transfer.

In a manual account the balance follows along: a purchase raises what the card owes, a payment lowers it,
and a statement email sets it to the printed figure plus whatever happened after the statement closed.

The email comes days after closing and usually doesn't print the closing date. The app takes it from the PDF statement when
you've imported it, else from the card's usual closing day (from earlier PDF statements, or the one typed under
**Accounts → Cards**) when that lies in the week before, else it goes by the due date, which Synchrony sets at least 23 days
after closing. The day it used is shown under **Recent emails**. Importing the PDF statement later replaces the emailed
balance for that day; Undo puts it back.

**Already there.** An alert whose amount matches a transaction already in the account within three days
(from a statement you imported, typed by hand, or another person's alerts for the same card) is marked
**Already there** and not added again.

## When the statement arrives

Import the card's statement as usual (CSV or PDF, see [Importing](importing.md)). Rows that match a
transaction recorded from an alert (same account, same amount, within three days) are listed under
*Likely duplicates* as "confirms … from an alert email". Importing **confirms** them instead of adding them
again:

- the transaction takes the statement's description, and its payee and category follow it, unless you
  edited the transaction yourself;
- its date and amount stay as they were;
- it counts as part of that statement on **Accounts → Data coverage**.

Each card on the Email alerts page shows how many of its alerts are still *not on a statement yet*.
**Undo** on the import puts confirmed transactions back exactly as they were, unconfirmed.

## The email list

**Recent emails** shows what happened to each email:

| Status | Meaning |
| --- | --- |
| **Recorded** | Added as a transaction or a balance. |
| **Already there** | The account already had it. |
| **Waiting** | Its card has no account yet. |
| **Left alone** | Not an alert Wyvern Money records (marketing, a reminder, a declined charge, one the bank asks you about, a card you leave alone). |
| **Not verified** | The bank's signature didn't check out, so it was ignored. |
| **Couldn't read** | It looked like an alert but its layout wasn't understood, or it doesn't say plainly that the charge happened. The reason is beside it. |

A *Couldn't read* email also sends one notification a day. Nothing was recorded from it: check the
account against the next statement. A new layout usually means the bank changed its email.

## If the inbox can't be checked

The inbox card shows *The last check didn't get through* and what went wrong, in plain words:

| Message | Try |
| --- | --- |
| The mail server refused the sign-in | Create a new app password and enter it in the inbox's settings. Changing the mailbox's real password cancels its app passwords. |
| Couldn't open a secure connection (TLS) | Check the server name and port (993 for most services). |
| That mail server is on a private network | A mail server on your home network can be linked only by an owner or admin. Nobody can link this server itself. |
| Couldn't reach the mail server | Check the server name and port, or wait: it's often a short outage. |
| That folder doesn't exist | Use `INBOX`, or the exact name of the folder your filter files the mail into. |

The background check notifies you once a day while the inbox can't be checked (a refused sign-in at
once, a network problem only after a day without success).

## Tips

- One alerts mailbox can take several banks and several cards; each card gets its own account.
- Two people can follow the same shared card from their own inboxes: the second person's copy of each
  alert is marked *Already there*.
- Alerts are a stopgap between statements. Keep importing the statements: they confirm the alerts, fill
  in anything that never sent one, and give **Data coverage** its balance checks.
- Data coverage colours months whose transactions came from alerts in their own colour (*Alert email*).
  An account fed by alerts counts as out of date after 35 days without anything new.

---

## Under the hood

- Tables (`src/lib/db/schema/email.ts`): `email_links` (one per person: host, port, username, folder,
  read cursor `uid_validity`/`last_uid`, password AES-GCM with AAD `email-link-password:<userId>`),
  `email_cards` (bank + last four → account, per person), `email_messages` (one per email read: outcome,
  reason, parsed details, the transaction it became; unique per person + message key). All three are in
  household backups (`TABLES`), the password in `SECRETS`; "Export my data" lists the person's own link
  (never the password) and cards.
- Reading (`src/lib/email/imap.ts`, `imapflow`): TLS on 993 or STARTTLS on 143, certificates checked,
  `EXAMINE` (read-only), `UID SEARCH`, at most 200 emails per check and 2 MB per email. The cron job
  (`EMAIL_CRON`, default `4,19,34,49 * * * *`) runs up to 5 rounds per inbox; checks for one person never
  overlap.
- Trust (`src/lib/email/sender.ts`): the topmost `Authentication-Results` header (added by the alerts
  mailbox's own provider) must show DMARC pass for the From domain, or a DKIM pass signed by one of the
  bank's domains. Anything else is *Not verified*. No email text ever goes to the AI.
- Parsing (`src/lib/email/parsers/`): one deterministic parser per bank, chosen by sender domain. Fixtures
  in the tests are synthetic; real emails never enter the repository.
- Recording (`src/lib/email/ingest.ts`, `plan.ts`): a transaction has `external_id = email:<key>` (no sync
  or import touches it); a statement email is a balance with `source = 'email'` (`recordBalance` in
  `finance/entry-balance.ts`) on the day `statementDay` works out, skipped when that day already has a recorded balance. Purchases and payments
  move a manual account's balance like a hand entry (`shiftBalance`).
- Confirming (`actions/imports.ts`): the import preview marks a match with `alertId`; the commit's
  `confirm` list sets the row `reconciled`, puts it in the import batch and keeps the before-values in
  `import_batches.details.confirmed` for Undo. A confirmed row can't be deleted from Transactions.
