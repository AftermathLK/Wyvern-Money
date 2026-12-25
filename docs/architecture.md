# How it's built

For anyone who wants to read the code, change it, or decide whether to trust it. This is the short version;
[CLAUDE.md](../CLAUDE.md) has every rule and its reason.

- [In one picture](#in-one-picture)
- [What happens when…](#what-happens-when)
- [Where things are](#where-things-are)
- [Rules that hold everywhere](#rules-that-hold-everywhere)
- [How it's checked](#how-its-checked)
- [Choices, and what they cost](#choices-and-what-they-cost)
- [Built with AI](#built-with-ai)

## In one picture

```mermaid
flowchart LR
  people["Browsers and phones<br>of the household"] --> app
  out["Bank connections, quotes,<br>alert mailbox, push, AI"] <-.->|"only what<br>you set up"| app
  subgraph server["Your server"]
    app["The app<br>pages, changes, scheduled jobs<br>(one Node.js process)"]
    db[("PostgreSQL 16")]
    files["Two folders<br>backups and receipts"]
    app <--> db
    app --> files
  end
```

Two containers, and nothing else to run. The app is [Next.js 16](https://nextjs.org/) in TypeScript; it reads and writes the database with
[Drizzle](https://orm.drizzle.team/). What goes to the services outside is listed in the
[Privacy model](wiki/privacy-model.md#what-leaves-the-server).

## What happens when…

**…you open a page.** The server works out who you are from the session cookie, reads what that person may see, does the sums, and sends the finished
page. What you may not see isn't hidden somewhere in the page: it was never sent.

**…you change something.** The form calls a *server action*. It checks the session, the input, and your access to that account, then makes the change in one
database transaction, all of it or none. The database writes down who changed what, which is the **History** in every transaction's menu.

**…a bank syncs.** A scheduled job, or the Sync button, asks the bank's connector for news. The connector turns the bank's answer into one common shape. Then,
in one transaction: accounts and transactions are added or updated (never over what a person edited), sorted by your rules and by what was learned before, balances
are recorded, and transfers between accounts are paired. If you turned on an AI, it adds its suggestions afterwards.

**…the app starts.** It brings the database up to date first (the files in `drizzle/`), then answers, and starts its scheduled jobs: bank syncs, quotes,
alerts, backups, housekeeping.

## Where things are

| Folder | What's in it |
| --- | --- |
| `src/app/` | The pages, and the few addresses for machines (health, backups, exports, receipts, push, AI access) |
| `src/components/` | What the pages are made of, by feature; basic parts in `ui/` |
| `src/lib/actions/` | Every change a person can make |
| `src/lib/data/` | Every read of the household's data |
| `src/lib/finance/` | The sums. Most files are plain functions, with their tests beside them |
| `src/lib/providers/` | The bank connectors, one folder each, and the sync that uses them |
| `src/lib/db/`, `drizzle/` | The tables, and the steps that change them from version to version |
| `scripts/`, `docker/` | Database updates, the demo household, the checks you can run, the container's start |
| `deploy/unraid/` | Templates, compose file and guide for Unraid |
| `docs/` | The guides |

Good places to start reading:

| To find out | Read |
| --- | --- |
| Who may see an account | [`src/lib/auth/access.ts`](../src/lib/auth/access.ts) |
| How amounts are read, added and shown | [`src/lib/money.ts`](../src/lib/money.ts) |
| How a figure on a page is made | its file in [`src/lib/data/`](../src/lib/data), then the sums in [`src/lib/finance/`](../src/lib/finance) |
| How a sync works | [`src/lib/providers/sync-engine.ts`](../src/lib/providers/sync-engine.ts) |
| What a new bank connector must do | [`src/lib/providers/types.ts`](../src/lib/providers/types.ts) |
| How saved keys are encrypted | [`src/lib/crypto.ts`](../src/lib/crypto.ts) |
| What runs by itself, and when | [`src/lib/cron/scheduler.ts`](../src/lib/cron/scheduler.ts) |

## Rules that hold everywhere

- **Money is whole cents.** Balances, transactions and their totals are never floating-point numbers, so nothing is lost to rounding when they are added up or
  split. (Projections of the future, such as retirement, are estimates.)
- **One place decides who sees what.** Every read of an account goes through the same rule. Being the household's owner or an admin never opens another
  person's personal accounts. The one deliberate exception is the household backup: it holds everything, and opens only with its passphrase
  ([Privacy model](wiki/privacy-model.md)).
- **What a person did wins.** A sync, a rule or the AI doesn't overwrite a category, a name or a note that somebody set by hand.
- **The database guards itself, too.** It keeps the change history, and refuses to change the amount, date or account of a transaction in a locked statement, whatever
  part of the app asks.
- **Bank connectors are kept apart.** The rest of the app knows only the common shape, so adding or losing a provider touches one folder.
- **Pages load nothing from elsewhere.** Scripts, fonts and pictures come from your server, and the browser is told to refuse the rest (Plaid's own
  sign-in window is the one exception).

## How it's checked

| Check | What it does |
| --- | --- |
| Unit tests | Over 1,200, mostly for money, dates, imports and the sums. No database needed |
| Database tests | Over 250, against a real PostgreSQL: people using shared and personal accounts at once, a charge's life across several bank feeds, saves at the same moment |
| Books check | Works the app's totals out again in SQL written apart from the app, and compares. You can run it on your own data: it only reads, and prints no amounts |
| Ledger check | Looks for things that must never be, such as split parts that don't add up to their charge |
| Every change | GitHub runs all of these on made-up data, and installs the app from scratch with Docker Compose ([checks.yml](../.github/workflows/checks.yml)) |
| Every version | Its image is started and tried on Intel/AMD and on ARM before it is published ([release.yml](../.github/workflows/release.yml)) |

[Troubleshooting](wiki/troubleshooting.md) says how to run the books check yourself.

## Choices, and what they cost

- **One process for everything.** No Redis, no queue, nothing more to maintain. The cost: run one copy of the app only. Some locks and limits live in its
  memory, so two copies on one database would get in each other's way.
- **No address for other programs to change things.** The only one for them is [AI access](wiki/ai-access.md), which can read and nothing else. The cost:
  you can't script an entry; a CSV import is the way.
- **Rules first, AI second.** Sorting works without any AI, by rules and a memory of your own corrections, which you can read and change. An AI, if you connect one, only
  suggests: a person approves.
- **Statements and paystubs are read in your browser.** The PDF itself is never uploaded, only the rows and figures you confirm. The cost: a scanned statement
  without text in it can't be read.
- **Database changes go forward only.** Going back a version after one needs the copy you made before the update
  ([Updating](wiki/installing.md#updating)).

## Built with AI

The code, the tests and these guides were written by Claude, Anthropic's AI, directed by one person who decides what the app should do and uses it for their own
household's money every day. Several AI tools then reviewed it in rounds: each finding was checked against the code, and what was real got fixed. No
professional security firm has examined it.

What that means for you:

- **Don't take anyone's word for it.** That's why the checks above exist, why you can run them on your own data, and why the code is open.
- **The code explains itself more than usual.** Long comments and [CLAUDE.md](../CLAUDE.md) hold the reasons, because each AI session starts by reading them. They help people
  just as well.
- **Human eyes are very welcome.** If something looks wrong, it may be: [CONTRIBUTING.md](../CONTRIBUTING.md) says how to report it, and [SECURITY.md](../SECURITY.md) how
  to do it privately.
