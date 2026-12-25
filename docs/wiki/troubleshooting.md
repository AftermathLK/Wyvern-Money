# Troubleshooting and tips

## Stale data and re-linking

**Symptom:** a balance or transactions haven't moved for days.

1. **Accounts** shows each connection's status. Read it:
   - **Needs sign-in**: the bank wants you to sign in again, usually every few months. Press **Sign in again** on that connection.
     The app also tries it on its own once a day and tells you if it works again.
   - **Stale** (no success for 72 hours): press **Sync now**. If it still fails, reconnect.
   - **Failing**: the last sync failed but an earlier one worked. Usually a short outage at the bank or aggregator.
     Wait a few hours, then sync.
2. Open **Accounts → Data coverage** (`/accounts/coverage`). It lists, once per connection, what's stale and why,
   and whether each month's transactions add up to the balance changes. An imported account is stale after 35 days
   without new data.
3. On Overview, a **stale data** note counts connections that need attention.
4. Balances from a sync are dated. If an account shows an old date in amber, the bank last reported it then.
5. One account stands still while the others move? Open **Sync history** under its connection on **Accounts**: it says when
   the bank sent a balance, a transaction or a holding that can't be read. It comes in by itself once the bank sends it right.

**Balance is wrong by a few cents or a row?** Open **Accounts → Data coverage** and look for the month with a failed
balance check. Often a missing statement or a transaction the bank hasn't posted. Import the missing statement, or add
the transaction by hand with **Add transaction**.

**Sync limits:** SimpleFIN allows a limited number of requests per day, so repeated **Sync now** presses can use them
up. Let the schedule do the work.

## Data coverage

![Data coverage: each account's months, coloured by where the transactions came from](../images/coverage.webp)

The coverage page shows, per account and per month, where each transaction came from (a statement, a CSV, entered
by hand, or synced) and whether the posted transactions match the change in a checked balance.
Use it to spot a missing month before a report or a budget decision depends on it.

**A statement you imported doesn't show?**

- Check that the import finished: it's listed under **Settings → Data & backup → CSV imports** (PDF statements too). If it isn't there,
  the last step (**Import**) wasn't pressed.
- A month takes the colour of where *most of its transactions* came from. When your bank feed already had them, the
  statement's copies are skipped and the month keeps the "Synced" colour. The statement still counts: its balances
  are recorded, and a month they prove complete gets a check mark.
- A quiet month ("no transactions") clears once statements on both sides prove nothing is missing: import the last one
  before the gap and the first one after it.

## Duplicates and transfers

See [Matching and transfers](matching-and-transfers.md#why-a-transaction-appears-twice).

## When the numbers look wrong

Whoever runs the server can run the **books check**. It only reads (it can't change anything) and prints
pass or fail for each rule the numbers depend on, with counts but no amounts:

```sh
docker exec wyvern-money node dist/scripts/books-check.mjs         # Unraid
docker compose exec app node dist/scripts/books-check.mjs         # Docker Compose, in the folder with docker-compose.yml
```

It checks that split parts add up to their charge, linked transfers cancel out, Overview, Reports and Budget agree with
plain database sums for every person in every scope, All equals Family plus Personal, net worth equals the sum of the
balances, and investment growth plus money added explains every change in value. A failing line names the dates, months
or scopes to look at.

Dividends, reinvestments or a 401(k)'s buys showing up as income or spending? Investment and retirement accounts are
left out of cash flow, so check the account's type, and its **Count in cash flow** switch under **Settings…** in its
menu (see [Connecting accounts](connecting-accounts.md#account-settings)). An HSA you spend from with a card can be
switched on.

A split follows its charge when the bank posts it, even when the amount changes (a tip, say): the parts keep their
proportions and the transaction is marked for review, so check the parts and press **Mark reviewed**.

## A forgotten password

Nobody can look a password up, and no one in the household can change somebody else's. Whoever runs the server can set a new one, in a terminal there:

```sh
docker exec -it wyvern-money node dist/scripts/reset-password.mjs     # Unraid
docker compose exec app node dist/scripts/reset-password.mjs          # Docker Compose, in the folder with docker-compose.yml
```

On Unraid you can also click the app's icon on the **Docker** tab, choose **Console**, and type `node dist/scripts/reset-password.mjs`.

It asks whose password it is, then for the new one twice. Nothing shows while you type. If two-factor sign-in is on it stays on, unless you say that the
authenticator app and the recovery codes are both lost.

Afterwards that person is signed out on every device, their AI access tokens stop, and they get a notice that it happened. A lockout after wrong tries ends
as well. Passkeys keep working: a lost device's is removed under Settings → Account.

If you ran it for somebody else, have them change the password under **Settings → Account**, so that only they know it.

## Web app problems

| Symptom | Fix |
| --- | --- |
| "No answer from the app, so this may or may not be saved" | The connection dropped or the app was restarting. What you typed is still there: press the same button again once you're back online. When adding something, the message says it won't be added twice. |
| "Your first try was saved after all" | You changed something after a try that got no answer, and that first try had been saved. Look at it before pressing the button again, which would add another one. |
| "The app was updated while this page was open" | Nothing was saved. Copy what you typed, reload the page and save it again. |
| "Failed to find Server Action" after an update | Reload the page. An open tab is still using the old code. |
| A page shows errors that a reload doesn't fix, or new pages look unstyled | An old service worker is serving cached files. In the browser, open the site's settings (or DevTools → Application) and **unregister the service worker** and **clear site data** for the app's address, then reload. |
| Sign-in just returns to the login page over `http://` | The server's `COOKIE_SECURE` must be `auto` or `false` for plain `http://`. Ask whoever runs the server. |
| You forgot your password | See [A forgotten password](#a-forgotten-password). |
| Sign-in is locked after wrong passwords | Wait 15 minutes. The lock is per email and per network address, and for a whole connection after 30 wrong tries (that one doesn't hold you up at an address where you signed in during the last 30 days). |
| "This setup has run out" when turning on 2FA | It took over 15 minutes, or the app restarted. Start again; remove the unfinished entry from your authenticator app. |
| "That Paperless address isn't allowed yet" | An owner or admin adds it under Settings → Household → Paperless. |
| The 2FA code is rejected at sign-in | Check the phone's clock, then try the next code. If you lost the phone, use one of your 10 recovery codes. Lost those too? See [A forgotten password](#a-forgotten-password). |
| "This server can't check authenticator codes" | The server's `APP_ENCRYPTION_KEY` isn't the one 2FA was set up under. Sign in with a recovery code, then turn 2FA off and on again under Settings → Account (or put the old key back). |
| No "Sign in with a passkey" button, or "Passkeys work only on the secure (https) address" | You're on the `http://` address. Open the `https://` one (with Tailscale, `https://….ts.net`). |
| "Wyvern Money doesn't know this passkey" | It was removed here, or it was made for the other address. Sign in with your password, then add a passkey on this address. |
| "Cancelled, or no passkey for this address was chosen" | The device has no passkey for this address, or the prompt was closed. Sign in with your password. |
| The AI assistant says 401 or "unauthorized" | The token was revoked, expired, or stopped when the password changed. Make a new one in Settings → Data & backup → AI access. |
| The AI assistant can't connect at all | It must connect from a device that reaches Wyvern Money (on your home network or VPN), with the address ending in `/api/mcp`: Claude Code works; the Claude phone app, claude.ai and Claude Desktop's Connectors connect from Anthropic's servers and can't (see [AI access](ai-access.md)). |
| The AI assistant doesn't see my personal accounts | The token was made without them. Make a new one with **Include my personal accounts** ticked. |
| Can't install the app or get notifications | You're on plain `http://`. Use the HTTPS address. |
| Push notifications stopped | Turn push on again on that device (see [Notifications and push](notifications.md#push-to-a-phone)). |
| An Excel workbook (.xlsx) is refused | In Excel, choose **Save as → CSV** and import that. |
| Imported PDF refused | It's a scanned image or password-protected. Download a text PDF or a CSV from the bank. |

## Tips

- Set up categories and rules in the first week. Most transactions are then right without you.
- Use **Personal** scope on Overview when you want only your own numbers; **Family** for the shared view.
- Mark statement and CSV imports with the right account before you press Import; Undo is possible but tedious.
- Keep a nightly backup and a copy of it off the server (see [Backups and restore](backups.md)).
- Pressing **Sync now** a lot doesn't speed anything up. Connections sync on schedule.

---

## Under the hood

- Month colours, checks and gaps: `computeCoverage` in `src/lib/finance/coverage.ts`.
- Connection status: `feedHealth` in `src/lib/finance/coverage.ts` (pure); page in `src/lib/data/coverage.ts`.
  No free-text provider errors appear on that page.
- Errors from syncs are written to `sync_logs`; scheduled-job results show on System.
- A new password from the server: `scripts/reset-password.ts`, `src/lib/auth/password-reset.ts`.
- The books check: `src/lib/books/check.ts`, run by `scripts/books-check.ts` on a read-only database connection.
- Service worker: `public/sw.js`. Financial pages are never cached; static assets are.
