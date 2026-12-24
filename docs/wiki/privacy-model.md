# Privacy model

Wyvern Money is one household, but not everything is shared. The rule is simple:

> **Roles never give access to another person's personal accounts.** Not the owner, not an admin.

The only exception is the **household backup**, which only the owner can make and restore. It contains everyone's
data and is protected by its passphrase.

## What each person can see

| Thing | Who sees it |
| --- | --- |
| **Personal account** (visibility *personal*) | Only its owner. |
| **Shared account** | Every member, at the level chosen: **editor** (categorize, split, link transfers, sync) or **viewer** (read only). |
| **Personal category, rule, memory** | Only its owner. In a shared transaction, another member sees the category masked as "<Name>'s personal". |
| **Family category, rule, memory** | Everyone. A family rule runs on shared accounts and its author's private ones, never on another member's; whoever changes it, switches it on or moves it becomes its author. A private account it names is shown only to that account's owner. |
| **Bank connection** | The person who linked it. A member who sees one of its accounts sees that it synced, when, and whether it worked: no counts, and none of the bank's own messages. |
| **Transactions** | Those in accounts you can see. |
| **Receipts** | Same as their transaction. Editors attach and delete them; viewers only look. |
| **Expected refunds** | Same as their charge's account; the deposits suggested for one come from that account only. Alerts go to the person who marked it. |
| **Locked statements and change history** | Same as the account or transaction. History names follow what you may see: another member's personal category is masked, an account you can't open is "an account you can't see". |
| **Collections** | Same as their account (**Only me** or **The household**), items, photos and graded slabs' cert numbers included. A linked purchase or deposit shows only to someone who can see its account. A cert already held in a collection you can't see isn't mentioned to you. |
| **Card limits and closing days** | Same as the card. A typed one is the card's, so everyone who sees the card sees it. |
| **Paystubs, pay history, 401(k) & HSA, and Paperless link** | Only the person who added them. |
| **Goals** | Family goals: everyone, following shared accounts and family categories. Personal goals: only their owner. |
| **Planned bonuses** | Only the person who planned them, even when part goes to a shared debt or a family goal. |
| **Saved reports and watchlists** | Household reports: everyone, reading only shared accounts and family categories. Personal reports: only their owner. |
| **Debt terms** | Same as the account they're on. |
| **Passkeys and sessions** | Only you see and manage yours, whatever anyone's role. A deactivated member's passkeys and sessions stop working. |
| **AI access tokens** | Only you see, make and revoke yours. A token reads what you see, shared accounts only unless you include your personal ones, and changes nothing. What it reads goes to the AI service you connect. |
| **Notifications** | Only for accounts you can see. |
| **Home valuation key, PSA key, AI key, provider keys** | Never shown again after saving. Admins can set them. |
| **Backups** | Owner only. The file holds everyone's data. |
| **Background jobs** (Settings → System) | Admins see when each ran and whether it worked, not how much it did: that would tell them what the others have. The server's own log says more, and so does the page while one person has the server to themselves. |

Another member's personal account is never listed, counted or named to you: not in Accounts, Transactions, Budget,
Investments, Reports, Overview totals, the search box, or the Ctrl/Cmd+K palette (its merchants come only from
accounts you can see). The app says "Unknown" or leaves it out rather than confirming that it exists.

How you arrange Overview (**Customize**) is yours alone: it changes no one else's.

## Scope switcher

The top bar's scope switcher narrows what you see:

- **All**: everything you're allowed to see.
- **Family**: only shared accounts and family categories. Good for a joint view.
- **Personal**: only your own personal accounts.

Scope is a view, not a permission. It never shows more than **All** does.

## Sharing an account

Only the account's owner can change its sharing. Shared accounts can be given to every member as editor or viewer.
Making an account personal again keeps the earlier levels, so sharing again restores them.

## What leaves the server

- **AI categorizer**: the bank's wording without its longer numbers (account, card, phone, reference), direction, amounts and category
  names. No account names or balances. The wording can hold a name, such as whom a payment went to. Personal accounts only when their owner asks. See [Categories, rules and AI](categories-rules-and-ai.md#what-it-sends).
- **AI transfer review**: the same wording, direction, amounts, account type and day gaps. No account names. New rows of shared
  accounts after each sync, unless it's switched off under Rules & Learning → Transfers; personal accounts only when their
  owner presses **Check with AI**.
- **Quotes**: ticker symbols to Yahoo Finance, those you hold and the four funds of the market comparison, and only once the
  household has an investment or retirement account. No holdings or quantities. Metal prices (gold, silver, platinum,
  palladium) come the same way.
- **401(k) statements**: once you drop them and pick the account, the preview looks up each fund's daily prices at Yahoo
  Finance: by its ticker, or by the fund's name when the statement prints none. No amounts, units, plan or employer. The
  statements themselves are read in your browser.
- **Collection prices**: a card's name and number (when you search) and its catalog id (each day) to TCGdex or
  Scryfall. Nothing about you, the quantity or what you paid.
- **Graded slabs**: only the cert number, to PSA with the household's own key, when you press **Fill in from PSA**.
  A label's barcode is read on your device.
- **Card photos**: **From a photo** reads the card on your device; the name and number it finds go to the card catalog, the photo doesn't.
  Only **Ask the AI**, there once an owner or admin has turned on *Identify cards from photos*, sends the shrunk photo, once, to the
  household's AI endpoint with a fixed question. It isn't kept.
- **Home estimates**: only the property address, sent to RentCast with the household's own key. The **Zillow** and **Redfin** links beside
  a home open a search for its address when you press them: at Zillow, and for Redfin through DuckDuckGo.
- **Push**: the notification text, encrypted for your device, to your browser's push service, with a contact address as its rules ask: the
  server's `APP_URL`, or `VAPID_SUBJECT` when that is set (see [Running on Unraid](running-on-unraid.md)).
- **The pages themselves** load nothing from other sites and run only the app's own scripts; your browser enforces it. The one
  exception is Plaid's own sign-in window, when you link a bank with it.
- **Bank syncs**: the connection you set up, to Plaid, SimpleFIN or SnapTrade.
- **Paperless**: your own Paperless server is asked for the paystubs you tagged. Nothing is written there.
- **Email alerts**: the server signs in to your alerts mailbox with its app password and reads it
  (read-only). Nothing is sent there, and no email text goes to the AI. Your inbox, cards and emails are
  visible to you alone; what they record follows the chosen account's sharing.

Receipts never leave the server: no AI, no OCR. A collection's cost receipt can be read on your own device to fill in
its line; nothing is sent anywhere to be read. A collection price alert is seen only by the person who set it.

Nothing else is sent to outside services.

## Tips

- Keep personal spending in personal accounts and personal categories if you want it private from partners.
- A member who leaves should be deactivated (an owner or admin: **Settings → Household**, the member's menu, **Deactivate**). They are
  signed out, their AI tokens stop, and nothing more reaches their devices. Their personal accounts stay theirs: nobody else sees
  them, and their bank connections stop syncing unless one of the accounts is shared. **Reactivate** lets them in again. To end only
  their sessions, use **Sign out everywhere**.
- Keep backup passphrases out of the backup file's folder.

---

## Under the hood

- Access rules: `src/lib/auth/access.ts` (`accessConditions`: a member row must exist, and the account must be owned
  by the viewer or shared; merged sources are hidden unless `includeMerged`). Session and role checks:
  `src/lib/auth/dal.ts`. Every data read goes through `src/lib/data/*`.
- Category and memory privacy: `memoryOwnerFor()` and `shownOnShared` in `src/lib/finance/categorize.ts`, `getCategoryIndex` masking.
- Where a rule runs: `ruleReaches()` in `src/lib/finance/rules.ts`.
- What others hear of a sync: `src/lib/providers/sync-view.ts`. Whose personal keys: `src/lib/providers/key-holder.ts`.
- Scope cookie: `dm_scope` (`all`, `family`, `personal`).
- Account sharing: `account_members` (`access_level`) and `accounts.visibility`.
