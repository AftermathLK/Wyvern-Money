<p align="center"><img src="docs/images/logo.png" width="112" alt="The Wyvern Money logo: a small dragon curled into an S"></p>

<h1 align="center">Wyvern Money</h1>

<p align="center"><b>Your household's money, on your own server.</b><br>
Bank accounts, budget, bills, investments, plans and taxes in one place, shared where you want and private where you don't.</p>

<p align="center"><a href="docs/wiki/installing.md">Install</a> · <a href="docs/wiki/README.md">Guides</a> · <a href="docs/wiki/security.md">Security</a> · <a href="docs/wiki/privacy-model.md">Privacy</a> · <a href="#see-it">See it</a></p>

<p align="center"><a href="https://github.com/AftermathLK/Wyvern-Money/actions/workflows/checks.yml"><img src="https://github.com/AftermathLK/Wyvern-Money/actions/workflows/checks.yml/badge.svg?branch=main" alt="Whether the newest version passes its checks"></a></p>

<p align="center"><a href="docs/images/hero.webp"><img src="docs/images/hero.webp" alt="Wyvern Money's Overview on a computer and a phone: net worth over six months, and what is safe to spend"></a></p>

It runs on your own machine as two containers (the app and PostgreSQL), works in any browser, and installs on phones as an app.

- **No company in between.** No account with us, no ads, no usage statistics. [What goes out, and to whom](docs/wiki/privacy-model.md#what-leaves-the-server).
- **Made for a household.** Shared accounts for the family, personal ones that nobody else sees, whatever their role.
- **It only reads your banks.** It can't move money.
- **The figures add up.** Whole cents, never rounding errors, and a built-in check that recomputes its own totals.

> **A personal project, shared as it is.** It is used every day by one household, but bugs may exist. Check figures that matter
> against your bank, keep backups, and don't take anything it shows as financial or tax advice. Taxes, retirement
> plans and most bank feeds follow the United States.
>
> **Built with AI.** Claude, Anthropic's AI, wrote the code, directed by one person who decides what it does. Over 1,200 tests run on every change, and
> AI tools have reviewed it in several rounds, but no professional security firm has. [How it's built and checked](docs/architecture.md).

## See it

<p align="center"><a href="docs/images/tour-preview.webp"><img src="docs/images/tour-preview.webp" width="820" alt="A short tour through Overview, accounts, quick review, budget, forecast, reports, investments and retirement"></a><br>
<a href="docs/images/tour.mp4?raw=true">Download the longer tour</a> (a one-minute video, 8 MB, no sound)</p>

<table>
<tr>
<td width="50%" valign="top"><a href="docs/images/transactions.webp"><img src="docs/images/transactions.webp" alt="The month's transactions with categories and accounts"></a><br><b>Transactions</b><br>Rules and memory sort them, transfers find each other, receipts stick to them.</td>
<td width="50%" valign="top"><a href="docs/images/review.webp"><img src="docs/images/review.webp" alt="One transaction to review, with Skip and Accept"></a><br><b>Quick review</b><br>What's new, one by one, with a few keys or swipes. Every step has an Undo.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/images/budget.webp"><img src="docs/images/budget.webp" alt="The month's budget by category with targets, spent and available"></a><br><b>Budget</b><br>Targets, rollover, what's safe to spend, and a fair split of shared costs.</td>
<td width="50%" valign="top"><a href="docs/images/forecast.webp"><img src="docs/images/forecast.webp" alt="The checking balance projected for 60 days"></a><br><b>Forecast</b><br>Every paycheck, bill and card payment ahead, and a warning before a balance runs low.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/images/money-flow.webp"><img src="docs/images/money-flow.webp" alt="A flow chart from income to bills, everyday spending and what was left over"></a><br><b>Reports</b><br>Flow, categories, year over year, merchants, fees, and reports of your own.</td>
<td width="50%" valign="top"><a href="docs/images/subscriptions.webp"><img src="docs/images/subscriptions.webp" alt="Subscriptions with price rises, duplicates and renewals marked"></a><br><b>Subscriptions</b><br>Price rises, duplicates, and yearly renewals before they happen.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/images/investments.webp"><img src="docs/images/investments.webp" alt="Portfolio value against the same money in an S&amp;P 500 fund"></a><br><b>Investments</b><br>Growth apart from what you put in, beside the same money in an index fund.</td>
<td width="50%" valign="top"><a href="docs/images/retirement.webp"><img src="docs/images/retirement.webp" alt="Savings by age until 95 with the assumptions beside it"></a><br><b>Retirement</b><br>Your own assumptions, run through 5,000 simulated markets.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/images/debt.webp"><img src="docs/images/debt.webp" alt="A payoff plan comparing avalanche, snowball and minimum payments"></a><br><b>Debt payoff</b><br>Avalanche, snowball, and what an extra payment does.</td>
<td width="50%" valign="top"><a href="docs/images/goals.webp"><img src="docs/images/goals.webp" alt="Goals with progress, pace and the month they will be ready"></a><br><b>Goals</b><br>Savings goals and yearly bills, with the pace you're really at.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/images/pay-history.webp"><img src="docs/images/pay-history.webp" alt="Pay by year from the paystubs"></a><br><b>Taxes and pay</b><br>A tax year by line, paystubs read on your device, and 401(k) and HSA limits.</td>
<td width="50%" valign="top"><a href="docs/images/overview-light.webp"><img src="docs/images/overview-light.webp" alt="Overview in the light theme"></a><br><b>Light, too</b><br>And Overview is yours to arrange.</td>
</tr>
</table>

<p align="center"><a href="docs/images/phones.webp"><img src="docs/images/phones.webp" alt="Overview, Transactions, Forecast and Goals on a phone"></a></p>

Everything shown is the made-up demo household that comes with the app.

## What it does

- **Accounts.** Bank feeds through Plaid, SimpleFIN Bridge or SnapTrade, manual accounts, CSV and PDF
  statement imports, and bank alert emails for cards no aggregator reaches. Duplicate feeds of one account
  can be merged. A Data coverage page shows gaps and stale feeds.
- **Transactions.** Categories, rules, merchant memory, splits, transfer matching, notes and tags, receipts
  (photos and PDFs), and hand-entered transactions. An optional AI categorizer (any OpenAI-compatible API)
  only suggests; a person approves.
- **Budget and bills.** Monthly budget with rollover and a year view (with CSVs), recurring bills and income, a
  subscription audit (price rises, renewals, duplicates), and a cash-flow forecast with low-balance warnings.
- **Investments.** Holdings, quotes, tax lots, dividends, fund costs, and performance (contributions vs growth,
  Modified Dietz). Home values from RentCast with the household's own key.
- **Collections**, if you keep any. Trading cards, coins and bullion count in net worth like any other account, with
  market prices, price alerts and what you sold in a tax year.
- **Reports.** Cash flow, categories, year over year, merchants and fees (with CSV export), a flow chart and spending
  map, custom reports you can save, and watchlists on Overview.
- **Goals and debt.** Debt payoff (avalanche and snowball), savings goals and sinking funds, bonuses put toward them,
  and a retirement projection.
- **Taxes and pay.** A tax year summary, paystubs (with an optional Paperless-ngx link), your pay history, and when
  you'll reach the 401(k) and HSA limits.
- **Household.** One owner, admins and members, invite links, two-factor sign-in, optional reverse-proxy
  sign-in. Notifications in the app and as Web Push.
- **Backups.** Encrypted household backups (download, or nightly to a server folder) that restore on any
  server, and "Export my data" for each person.

## Private by design

Every account is **personal** (only its owner sees it) or **shared** (members see it as editor or viewer).
Roles govern household administration only: **no role grants access to another person's personal accounts**,
not even that of household owner. Another member's personal accounts are never listed, counted or named; the app says
"Unknown" rather than confirming they exist. The one deliberate exception is the household backup, which
holds everyone's data and is protected by the owner's passphrase. Details: [Privacy model](docs/wiki/privacy-model.md).

Nothing leaves the server except for what you set up yourself:

- syncs with the bank connections, alert mailboxes and Paperless server you link;
- ticker symbols to Yahoo Finance, once an account holds investments, and the names of a 401(k)'s funds while you import its statements;
- a property address to RentCast, for home estimates with your own key;
- for a card collection: a card's name, number or catalog id to TCGdex or Scryfall, and a graded card's cert number to PSA with your own key;
- push messages to your own devices, through their browsers' push services;
- if you connect an AI: transaction descriptions (numbers of four or more digits are blanked out, names the bank wrote stay), directions, amounts and category names for its suggestions; account types too when it reviews
  transfers between shared accounts; and a card's photo when you turn that on and ask.

[What each one sends, and what never leaves](docs/wiki/privacy-model.md#what-leaves-the-server). How sign-in, saved keys and backups are protected, and what
isn't encrypted: [Security](docs/wiki/security.md).

## Install

```sh
# On Windows, type these in Git Bash (it comes with Git), not PowerShell.
mkdir wyvern-money && cd wyvern-money
get=https://github.com/AftermathLK/Wyvern-Money/releases/latest/download
curl -fLO $get/docker-compose.yml
curl -fL -o .env $get/env.example
openssl rand -base64 32   # for APP_ENCRYPTION_KEY; save it in your password manager too
openssl rand -hex 24      # for POSTGRES_PASSWORD
# Now open .env: put both in, and set APP_URL to the address you will open,
# such as http://192.168.1.10:3000
docker compose pull
docker compose up -d
```

Open `APP_URL` and create the household. **Do this before anyone else can reach the address:** whoever opens it first becomes the owner.
To look around with the demo household first, set `SEED_DEMO_ON_EMPTY=true` before the first start.

| Guide | What's in it |
| --- | --- |
| **[Installing](docs/wiki/installing.md)** | The whole way, step by step: what you need, HTTPS with Tailscale or a proxy, linking banks, backups, updating, going back, moving to another machine |
| **[Unraid](deploy/unraid/README.md)** | The built-in Docker tab (templates, no plugin), or Compose Manager Plus |
| **[Deployment checklist](docs/deployment-checklist.md)** | Going live, every update, rolling back, routine checks |

The image is made by GitHub from this code for each [version](CHANGELOG.md), for Intel, AMD and ARM. You can also
[build it yourself](docs/wiki/installing.md#building-it-yourself).

Keep the app off the public internet and reach it through a VPN (WireGuard, Tailscale); installing it on a phone, push notifications and passkeys need HTTPS.

## Configuration

Everything is in [.env.example](.env.example), with comments. The ones you must set are `APP_ENCRYPTION_KEY`,
`POSTGRES_PASSWORD` and `APP_URL`.

- **`APP_ENCRYPTION_KEY`** encrypts bank connection credentials, provider keys, two-factor secrets and the
  other stored secrets (AES-256-GCM). Losing or changing it makes them unreadable. Household backups don't
  depend on it: they open with their own passphrase.
- **Bank providers** (Plaid, SimpleFIN, SnapTrade), the AI key and the RentCast key are set in the app and
  stored encrypted; environment variables are optional.
- **Schedules** (`SYNC_CRON`, `QUOTES_CRON`, `BACKUP_CRON`, `EMAIL_CRON` and others) run in-process with
  node-cron; their last runs are on **Settings → System**.
- **Folders** in the image: `/backups` (`BACKUP_DIR`) and `/receipts` (`RECEIPTS_DIR`). Map both to host folders
  writable by uid 1001.

An empty variable counts as unset, so a blank field in an Unraid template falls back to the default.

## Guides

| Where | For |
| --- | --- |
| [docs/wiki](docs/wiki/README.md) | Using the app: setup, accounts, importing, budget, investments, reports, backups, privacy |
| [docs/wiki/installing.md](docs/wiki/installing.md) | Installing with Docker Compose, HTTPS, updating, moving |
| [deploy/unraid/README.md](deploy/unraid/README.md) | Installing on Unraid |
| [docs/deployment-checklist.md](docs/deployment-checklist.md) | Going live, updating, rolling back, routine checks |
| [CHANGELOG.md](CHANGELOG.md) | What's new in each version |
| [docs/architecture.md](docs/architecture.md) | How it's built and checked: one picture, where things are, the rules, the choices and what they cost |
| [CLAUDE.md](CLAUDE.md) | The full engineering notes, for people changing the code and for AI coding tools |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Reporting bugs and sending changes |
| [docs/wiki/security.md](docs/wiki/security.md) | How it protects what's in it, what it doesn't, and your part |
| [SECURITY.md](SECURITY.md) | Reporting a security problem privately |

## Develop

Needs Node 22.13+ and PostgreSQL 16.

```sh
npm install
cp .env.example .env        # set DATABASE_URL and APP_ENCRYPTION_KEY
npm run db:migrate
npm run db:seed             # optional demo household (-- --reset wipes first)
npm run dev                 # http://localhost:3000
```

Before a change is done:

```sh
npm run typecheck
npm run lint
npm test                    # unit tests beside their modules, no database needed
npm run build
```

GitHub runs these on every change, with the database tests and a Docker Compose installation from scratch.

After a schema change, `npm run db:generate` writes a new migration in `drizzle/` (never edit an applied one),
and `npm run dev` needs a restart.

## How it's built

- **Next.js 16** (App Router, Server Components, Server Actions validated with zod) and **PostgreSQL 16** with
  Drizzle. Two containers, no Redis, no queues: background jobs run in the app with node-cron.
- **Money** is stored as integer cents (`bigint`); quantities and prices as exact decimals. All parsing and
  formatting goes through `src/lib/money.ts`.
- **Access control** sits in one place (`src/lib/auth/access.ts`), and every read of financial data goes
  through it.
- **Providers** are isolated adapters under `src/lib/providers/`; the rest of the app reads normalized tables only.

[How it's built](docs/architecture.md) has the picture, a map of the folders, how everything is checked, and what was written by AI.

## License

Wyvern Money is free software under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0). You may use, change
and share it. If you share a changed version, or let other people use one over a network, you must offer them its source
code under the same license. It comes with no warranty. Its forecasts, payoff plans, retirement projections and tax figures are
calculations to check for yourself, not financial, tax or legal advice.

The bank, brokerage, grading and card services it can talk to belong to their owners and aren't connected with this project.
Each needs your own account and follows its own terms. The libraries it uses keep their own licenses.

## Support

Wyvern Money is free. If it's useful to your household, you can [buy me a coffee on Ko-fi](https://ko-fi.com/aftermathlk). ☕ Bug reports and ideas are
just as welcome in the [issues](https://github.com/AftermathLK/Wyvern-Money/issues).
