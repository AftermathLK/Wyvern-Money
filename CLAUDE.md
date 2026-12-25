# CLAUDE.md — Wyvern Money

Permanent engineering context for **Wyvern Money**, a self-hosted, multi-user personal & family
finance PWA (Next.js 16 + PostgreSQL 16, shipped as a 2-container Docker Compose stack).
Read this file before changing code.

The app's first name was **Dragon Money**. `src/lib/legacy-names.ts` holds the old names that stored data depends on (never
change them); the short prefix `dm` (cookies, `dm.actor`, the `dm_transaction_*` triggers, AI tokens, `DM_TEST_DATABASE_URL`) stays too.


---

## 1. Commands

| Purpose | Command |
| --- | --- |
| Install | `npm install` |
| Dev server (http://localhost:3000) | `npm run dev` |
| Production build | `npm run build` (Next standalone output + bundled `dist/scripts/*.mjs`) |
| Start built app | `npm run start` |
| Typecheck | `npm run typecheck` (= `npx tsc --noEmit`) |
| Lint | `npm run lint` |
| Unit tests | `npm test` (Node's test runner via `tsx`; `src/**/*.test.ts` next to the module they test; no DB needed) |
| Database rules (0033 lock order, invite claim, restore JSON references, ledger rules) | `DM_TEST_DATABASE_URL=<scratch db> npx tsx --test src/lib/db/hardening.db.test.ts` (skipped without it; every test rolls back; never real data) |
| The real actions as one member or another (sharing, rules, transfers, imports, Undo, syncs with a stand-in bank) | `DM_TEST_DATABASE_URL=<scratch db> npx tsx --test src/lib/db/actions.db.test.ts` (skipped without it; `DM_TEST_SEEDS=1-60` runs more of the random Undo sequences; each test makes a household and deletes it; never real data) |
| A charge's life across one or several bank feeds, day by day (pending, posted, tips, merges, a person's changes) | `DM_TEST_DATABASE_URL=<scratch db> npx tsx --test src/lib/db/charges.db.test.ts` (skipped without it; about 3 minutes; `DM_TEST_PART=0/6` one of six parts, each on a database of its own; never real data) |
| Generate SQL migration from schema | `npm run db:generate` |
| Apply migrations (programmatic, same as Docker) | `npm run db:migrate` |
| Push schema directly (dev only, no migration file) | `npm run db:push` |
| Seed multi-user Demo Mode household | `npm run db:seed` (`-- --reset` wipes all data first; `-- --if-empty` no-ops when users exist) |
| Drizzle Studio | `npm run db:studio` |
| Regenerate app icons (PWA, tab, Apple, badge) | `node scripts/make-icons.mjs` |
| Docker | `docker compose up -d --build` (from this code); `docker compose pull && docker compose up -d` (the ready-made image) |
| Docker: seed demo data | `docker compose exec app node dist/scripts/seed.mjs` |
| Unraid deploy (production target) | see `deploy/unraid/README.md`: built-in Docker-tab templates or Compose Manager Plus, with the ready-made image or one built by `build-image.sh` |
| Every update / rollback | `docs/deployment-checklist.md` (fingerprint, dump, build, Apply, checks, rollback, restore drill) |
| Same code in two places? | `sh deploy/tree-hash.sh` prints the same fingerprint in both (Git Bash on Windows) |
| Books check (read-only: splits, transfers, pages vs plain SQL, net worth, investment growth, plan history) | `npm run books:check`; Docker: `docker exec wyvern-money node dist/scripts/books-check.mjs` (exit 1 = a check failed) |
| Ledger check (read-only plain SQL: split sums and shapes, split rows paired as transfers, transfer links and pair states, other households' references (rows, statements, members, receipts, refunds), locked statements' sums, undone-import rows, plan statement rows outside a plan import, future or stale dates, double imports of one statement period, alert doubles) | `npm run ledger:check` (`-- --ids` lists up to 10 row ids per hit); Docker: `docker exec wyvern-money node dist/scripts/ledger-integrity.mjs` (exit 1 = a `fail` rule hit; warnings don't fail) |
| A new password for someone who can't sign in (asks whose and for it; only from the server's terminal) | `npm run password:reset`; Docker: `docker exec -it wyvern-money node dist/scripts/reset-password.mjs` |

Local dev without Docker needs a PostgreSQL 16 reachable via `DATABASE_URL` (see `.env.example`).
`scripts/migrate.ts` and `scripts/seed.ts` load `./.env` themselves; the standalone `server.js` does **not**
(Docker passes env explicitly). Demo logins: `alex@demo.wyvern` (owner) / `jordan@demo.wyvern` (admin),
password in `src/lib/demo/constants.ts`.

## 2. Stack & conventions

- **Runtime:** Node 22 LTS (Docker: `node:22-alpine`, multi-stage, Next `output: "standalone"`).
- **Next.js 16 App Router**, TypeScript strict, `src/` layout, path alias `@/*` → `src/*`.
  - Server Components by default; client components carry `"use client"` and live next to their feature.
  - Mutations = **Server Actions** in `src/lib/actions/*.ts` (`"use server"`), validated with **zod**,
    returning `ActionResult<T>` (`{ ok: true, data } | { ok: false, error }`) via `runAction()`. Route
    Handlers only for machine endpoints (`/api/health`, future webhooks/push).
  - A `"use server"` file must export **only** actions: every exported async function becomes a
    publicly callable endpoint. Helpers live in `src/lib/data/*`, `src/lib/finance/*` or non-exported.
  - Code reachable from `src/instrumentation.ts` (the cron scheduler) must not import `server-only`
    modules (`dal.ts`, `session.ts`, `trusted-proxy.ts`). Account isolation lives in the cron-safe
    `src/lib/auth/access.ts` (re-exported by `dal.ts`); jobs read as a user via `systemAuthFor(user)`.
    `src/lib/notify/*`, `src/lib/backup/*` (except `attempts.ts`) and
    `data/{reports,budget,household,recurring,forecast,subscriptions,overview,transactions,saved-reports,refunds,cards,statements,history}`, `src/lib/email/*`,
    `src/lib/receipts/store.ts`, `src/lib/storage/folder.ts`, `data/{report-pages,performance,investments,target-mix,ai-access,collections}`,
    `src/lib/finance/collection-balance.ts`, `src/lib/market/{collectibles,collectible-history,card-prices,psa}.ts`,
    `src/lib/receipts/collection-receipts.ts` and
    `src/lib/mcp/tools.ts` (read by the books check) and `src/lib/books/*` are cron-safe.
  - Cookie-authenticated Route Handlers that change state check `isSameOrigin(req)`
    (`src/lib/http/same-origin.ts`) first; Server Actions have their own CSRF protection. The rule is `originMatches`
    (`http/origin.ts`, plain; MCP uses it too): the first `x-forwarded-host` else `host`, lowercase, default ports dropped, and
    an `http:` page never posts into a request `x-forwarded-proto` says is https. Not stricter on purpose: Tailscale Serve and
    other TLS-ending proxies may send no proto, and Next then fills in `http` for an https page.
  - `src/proxy.ts` (Next 16 replacement for middleware) does **optimistic redirects only**, and gives every page its
    Content Security Policy (`contentSecurityPolicy` in `src/lib/http/csp.ts`, plain; the offline page is a file, with `STATIC_PAGE_POLICY` from `next.config.ts` and no script) with a nonce per request: Next puts it on its own scripts,
    `layout.tsx` reads `x-nonce` for the theme script (so no page is built in advance). An inline script needs the nonce; a page that loads
    from, sends to or frames another server needs it listed there (only Plaid's are). Styles may be inline. No `strict-dynamic` and no
    `upgrade-insecure-requests` (plain http at home). A blocked load fails quietly: after a change to it, open every page listening for
    `securitypolicyviolation` (the console leaves out what a library catches, such as Zod's `new Function` try, which
    `src/instrumentation-client.ts` turns off).
  - A Server Component may *render* components from a `"use client"` module but must never call its
    functions or read its constants (they arrive as client references and throw or come back undefined).
    Shared pure helpers live in plain modules: date labels in `@/lib/dates` (`dayLabel`, `monthTick`),
    the chart palette in `src/components/charts/palette.ts`.
- **Styling:** Tailwind v4 CSS-first. Design tokens are OKLCH CSS variables in `src/app/globals.css`
  (`@theme inline`). Dark-first via `next-themes` (`class` strategy). shadcn/ui (radix base) components in
  `src/components/ui/` — edit freely, they are owned code. Class merging via the `cn` package
  (shadcn's clsx+tailwind-merge replacement), re-exported from `src/lib/utils.ts`. Toasts via `sonner`
  (offset below the 56px top bar).
- **Responsive tables:** column visibility uses container queries (`@container` on the table wrapper,
  `@2xl:`/`@5xl:` variants), not viewport breakpoints — the sidebar changes the real width. A full-width
  row (expanded detail, empty state) must `colSpan` only the *visible* columns (measure the header row,
  see `holdings-table.tsx`); spanning hidden ones makes the browser add empty columns. A `grid` list whose rows
  truncate a name needs `grid-cols-1` (= `minmax(0, 1fr)`): an auto track first grows to the longest name, which
  widens or clips the card around it.
- **Dialogs:** the primitives in `ui/dialog.tsx` and `ui/alert-dialog.tsx` keep to the window and scroll (`max-h`, one `minmax(0, 1fr)` column), and put the
  focus back where it was (`common/focus-return.tsx`: most are opened by state, so Radix knows no trigger). A form inside another form's dialog stops its
  submit event (`stopPropagation`: React runs the outer one's too, portal or not). A part of a form with a button of its own (a sale, a cost line, an alert
  in a collection item's window) takes `onKeyDown={onEnter(press)}` (`common/on-enter.ts`), so Enter never saves the outer form and drops what was typed, and
  `data-unsaved` holds the outer save back. What a person reads is never the validation library's text: `plainIssue` (`src/lib/plain-issue.ts`). Copying goes
  through `copyText` (`src/lib/copy-text.ts`; browsers have no clipboard on plain http).
- **Charts:** recharts in `src/components/charts/chart-kit.tsx` style (hairline grid, muted axes,
  `TooltipCard`). Categorical hues come from `--cat-1..6` / `--cat-other` in a fixed order and follow the
  entity, never its rank (asset classes map by `ASSET_CLASSES` index); one y-axis per chart; magnitude
  bars use a single hue; a legend or value list sits beside every multi-series chart.
- **Inline SVG with `<defs>`:** ids must be per-instance (`useId()`); a copy inside a `display:none`
  subtree otherwise breaks every other copy's `url(#id)`.
- **Numbers:** every currency figure, %, quantity and numeric table column uses `tabular-nums`
  (utility `.num` is defined in globals.css and also applies `tabular-nums`).
- **Icons:** `lucide-react` only.
- **DB:** PostgreSQL 16 + Drizzle ORM (`postgres` driver). Schema in `src/lib/db/schema/*.ts`,
  migrations in `drizzle/`. Never hand-edit applied migrations; generate new ones. A JS `Date` as a value in raw `sql` throws
  (the driver takes text there): `${d.toISOString()}::timestamptz`, or a column operator (`gt(table.createdAt, d)`).
- **Validation:** zod v4 at every trust boundary (actions, route handlers, provider payloads, env).
- **Scheduling:** `node-cron` started from `src/instrumentation.ts` (Node runtime only). No Redis, no queues,
  no extra containers. Ever. Jobs: provider sync, snapshots, housekeeping (also sweeps unused receipt files),
  quotes (`QUOTES_CRON`), collection prices (`collectible-prices`, daily 22:50 UTC),
  home values (`property-values`, daily, acts only on what is due), notifications, digests, household
  backups (`BACKUP_CRON`), bank alert emails (`email-alerts`, `EMAIL_CRON`). Every run goes through `runJob`
  (`cron/scheduler.ts`): one in-flight run per job in the process, and a manual run joins it. A job's summary counts everyone's things, so
  the System page shows it only while the server has had one person (`jobStatusFor`); the log always has it.
  A scheduled sync that can't reach its provider (`ProviderError` code `network`) is retried once
  5 min later in-process; only the retry's failure notifies. `SYNC_CRON` defaults off the top of the hour. A connection asking for a new
  sign-in (`reauth_required`) is tried too (`scheduledSyncDue` in `providers/sync-schedule.ts`, plain): on every run for 48 h after its last
  success, then once a day. A try that couldn't tell (network, 5xx) leaves it asked, a scheduled one never notifies again, and one that gets in
  says so ("syncing again", type `sync_complete`). Nothing runs for a deactivated person alone: their connection syncs, and their home is
  re-valued, only while one of its accounts (or the one it is hidden behind) is shared; what quiet hours held for them is dropped and no push
  reaches their devices.
- **Market data:** `yahoo-finance2` is imported **only** in `src/lib/market/quotes.ts` (cron-safe, no
  `server-only`). Quotes are cached in `security_prices` (global, no user data); a quote never rewrites a
  synced holding or balance — only manual holdings, whose account balance = Σ holdings.
  A manual holding's tax lots are one list in `holdings.metadata.lots`: every change (`addLot`, `changeLots` in
  `finance/lots.ts`) and the quote refresh's revaluing lock the account first, then read the holding, so two saves at once
  both count.
  `security_prices` is keyed by the Yahoo symbol from `quoteSymbol(ticker, securityType)` (`market/symbols.ts`, plain; crypto →
  `BTC-USD`, share class `BRK.B` → `BRK-B`, `UNDOTTED_CLASSES` for brokers that write `BRKB` (a looked-up list, never a rule),
  `CRYPTO_ALIASES` for renamed/ambiguous coins): every lookup goes through it. A symbol without a price is `failed` or
  `notListed` (`sortUnpriced`: Yahoo answered and never had one, like a plan's own fund code; said as "not on Yahoo", not an error). Quotes are fetched unvalidated and checked with zod (one stub sinks a
  validated batch); a failed batch falls back to one symbol at a time. Every quote run then tops up
  daily closes in `security_price_history` and dividends by ex-date in `security_dividends` (migration 0023; both
  global like `security_prices`, so not in household backups): `chart()` bars and events (`div|split`), 400 days on
  first fetch (about ten years, `BENCHMARK_HISTORY_DAYS`, for the comparison funds `BENCHMARK_SYMBOLS`: VOO, VTI, VT,
  BND, which the Refresh button always includes and the cron quote run once anyone here has a holding or an investment or
  retirement account: `scheduledSymbols`; before that nothing goes to Yahoo), then from `history_through` minus a 7-day
  overlap, at most every 12 h per symbol and 25 symbols per run (oldest first). Closes are split-adjusted, not
  dividend-adjusted. `security_prices.raw` keeps `historyStart` (the first day a full fetch asked for, dividends stored from it: a held fund that
  becomes a comparison fund is fetched in full once, and so is a symbol without one, its history fetched before dividends were), `lastSplit` and a fund's `expensePpm` (see Fund costs); a split newer than it re-fetches every stored day,
  since Yahoo re-scales the earlier closes and dividends. The plan and the event reading are plain
  (`market/history.ts`: `historyFetchStart`, `readChartEvents`, `newSplit`).
- **Notifications:** `src/lib/notify/` — `notify()` (prefs gating, quiet hours, dedupe), `push.ts`
  (`web-push`, prunes 404/410 endpoints; posts only to the browsers' push services, `isAllowedPushEndpoint` in `push-endpoint.ts`:
  https on 443, FCM, Mozilla, Apple, WNS by name, checked on subscribe, resubscribe and send; a failure is shown and stored as
  `pushFailureText(status)`, never the service's body; `failure_count` counts only refusals of the device (`refusesDevice`: not an outage, 5xx, 408,
  413 or 429), and one is given up on after 10 in a row and a week without a delivery (`giveUpOnDevice`); `notify()` tells its person of a dropped
  one, dedupe `push-removed:<id>`), `vapid.ts` (env keys, else generated + encrypted in
  `system_settings`, regenerated if the key changed), `jobs.ts` (NOTIFY_CRON alerts, hourly digests; each person's daily routine sends bill reminders,
  low-balance warnings, subscription notices, refund notices, collection price alerts and the digest). Each part of a job runs whatever the
  others do (`runSteps` in `steps.ts`, plain; a new alert is a step of its own): a routine's failed ones are tried again every hour that day, alone
  (`notify_daily_runs` keeps `{date, left}`; a weekly or monthly digest whose day the server was off comes on the first day it is back,
  `duePeriod` in `digest-period.ts`, plain), and `jobOutcome` makes the job show as failed on System, naming the part. A large charge or
  fee of an amount its account had in the last 10 days is announced unless it is the same charge (`announce` in `announced.ts`, plain): the earlier
  notice's row is gone, or still pending while this one posted; that notice's `data.transactionId` then follows it, so each covers one charge. Security notices use type
  `security`; fees `fee`, refunds `refund`, collection prices `collectible`.
- **CSV import:** the browser parses the file (`src/lib/import/csv.ts`, plain module) and sends normalized
  rows; actions in `actions/imports.ts` re-validate everything. Rows get a stable
  `external_id = "csv:" + sha256(account|date|amount|desc|occurrence)` so re-imports are no-ops; every
  import is an `import_batches` row that Undo reverses exactly (balance imports restore replaced days).
  The occurrence counts only the rows sent, so the preview returns `known` (earlier imports' and alert emails' rows it compared the
  file with) and the commit gets it back, with the run's `earlierBatches`: `rowOccurrences` skips the numbers those rows hold,
  so a second identical purchase, or a duplicate ticked anyway, is added, while the same rows sent twice add nothing.
  A balance file keeps each day's last balance (`mapBalances`): the top row when its dates run newest first, the bottom one when
  oldest first (`fileDayRow`, by most dates); the person can change it, and has to pick when the dates show no order.
  Rows and balances dated more than a day after the household's today are refused in the preview and again on
  commit (`futureDatedProblem` in `import/csv.ts`, `importToday` in the actions). Commits take the household group
  lock and lock their accounts (`lockAccounts`), then re-check them as active (`recheckActiveAccounts`); Undo takes
  the group lock and locks its batch row.
  `decodeCsv` reads the file's letters (UTF-8, UTF-16 with its mark, else Windows-1252), and a quote that never closes is an ordinary
  character in `parseCsv`, so it can't swallow the rows after it.
  A first row holding a date or an amount is data, not column names (`startsWithData`: some cards' export
  has no header, and "$-25.00" counts as an amount). A $0.00 row is left out, not "can't be read". A card or
  loan file whose payments come out as spending gets a "signs look reversed" note (`cardSignsLookReversed`).
  `notCsv` turns away a workbook or anything else that isn't text. The date format is the one that reads the dates of all of a group's files
  together (`dateFormatsIn` in `components/import/mapping.ts`; dots mean day first), and the page says when two fit.
  Several files at once (`components/import/bulk-import.tsx`): grouped by header format (one mapping per
  group), one account per file, a server preview per file (already-here duplicates + what the account
  already holds for those dates) plus `findCrossFileDuplicates` (`src/lib/import/overlap.ts`, plain) between
  the files; each file commits as its own batch and "Undo all" reverses them. The browser makes each batch's id (`importId`): a
  lost answer stops the run (`runInTurn`, `import/bulk-run.ts`, plain) with the files' outcomes shown, and "Import the rest"
  sends that file again under its id, which confirms it if it was saved; `undoImportAction`'s `ifThere` undoes one that
  may not exist.
- **PDF statements** go through the same bulk import. The browser reads the text layer with `pdfjs-dist`
  in a per-file Web Worker (`src/lib/import/pdf-text.ts` + `pdf.worker.ts`; no OCR: a scanned PDF is
  refused with a message) and `parseStatement` (`src/lib/import/statement.ts`, plain) finds the period,
  the opening/closing balances and the rows, trying sign rules until opening + Σ rows = closing. A
  statement that adds up also commits its two balances as snapshots (`source = 'statement'`, sign from
  the account's class, never over a real balance but a statement email's, which it replaces: `statement.emailed`), listed in
  `import_batches.details.statement` so Undo removes them and puts the emailed one back. On a cash or card account kept by hand with no
  feed merged in (`followsStatements` in `finance/statement-balance.ts`, cron-safe) they also take the place of a nightly copy, and the later
  copies and the current balance follow (`recordBalance`, as after an emailed statement), never past a balance recorded since. **Undo on an account
  kept by hand** (`undoImportBalances`, any import) replays everything that decided its balances with and without the import
  (`replay` in `finance/balance-replay.ts`, plain: typed balances, entries, statements, balance files, nightly copies, in the order they came) and
  moves each balance by the difference, so it ends as if the file had never been imported; editing or deleting an entry does the same
  (`changeEntryBalance`). A new way to change such a balance joins `replay` and `recordsOf`. It relies on when things came:
  `created_at` of rows and imports, and a snapshot's `updated_at` = when that balance was recorded, so a shift, a sign turn or an Undo
  never sets it to now. An import keeps only what is nowhere else (`import_batches.details`): the balances its own took the place of (`copies`,
  `emailed`, `replaced`) and `drift` (stored minus replayed when it came in; both follow `turnedImportBalances`); undoing one hands them on to the
  import standing there (`tellTheOthers`, by the replay's `wrote`: which import's balance each day held). `details.same` = days a file had at the very balance already
  there, decided once, when it came in. A day a file left alone had a balance then: when nothing on record was there yet, `recordsOf` adds the nightly copy that
  an emailed or typed balance has taken the place of since. Undo of a balance file leaves the days typed, stated or estimated since. A turned account keeps when it turned (`accounts.metadata.turned`), so a replay reads each balance in the sign it had
  then. On other accounts balances are only recorded: `removeStatementBalances`, and a day another import has too goes on to that one (`daysToOthers`, never over a balance recorded after that one;
  `forgetReplaced` takes a balance that is gone out of what others would put back). Undo gives an alert that had found its purchase in the file its own
  transaction (`alertsWaitAgain`, then `applyAgain`; its row counts from when the alert came, `countAsOfThen`), and so does deleting or moving a
  hand entry an alert had found. With a closing date but no period (some store cards), "Days in Billing Cycle" gives its start. One that doesn't add up records them only if the person ticks "Record its printed balances
  anyway". Amounts may lack the whole-dollar digit (some banks print `.25`, `-.10`), and a credit's minus may be a
  separate piece of text after the amount (some store cards: `$ 25.00 -`) or before it (other cards:
  `- $12.34`, `minusBefore`). Text in a box beside the rows (a card's rewards summary) prints on the same lines:
  `rowEnd` drops what follows the amount under the last column heading. A $0.00 line isn't a row (the server
  refuses zero amounts). Choosing one statement's account fills in the others with the same last four that
  have none. A card statement lists a
  purchase on its own date, which can fall in the previous statement's period (bought the day before, posted
  after the close): its closing date is stored in `import_batches.details.closing` (older imports: their
  newest row, `details.to`), and a row is never a duplicate of a row from a *separate* statement
  (closings more than 7 days apart; `separateStatements` in `import/overlap.ts`), neither in the preview
  nor across files. An exact `csv:` id a separate statement already holds moves to the next occurrence
  (`rowOccurrences`), so two identical purchases on one day straddling a close both import and a
  re-import of the same statement stays a no-op.
- **Retirement plan statements:** a 401(k) provider's quarterly PDFs ("Retirement Account Statement" with "Recent
  Activity" and "Units/Shares": `isPlanStatement`) go through the same file picker into their own screen
  (`components/import/plan-import.tsx`; other files picked with them are left for after). `import/plan-statement.ts`
  (plain) reads the period, the summary, each fund (name, ticker when printed, units, its seven figures) and every dated
  row (contributions, fees, plan credits, dividends and capital gains with price and units) and checks they add up; the
  server reads them again with zod (`checkedPlanStatement`) and works the checks out itself. `finance/plan-history.ts`
  (pure) turns quarters into days: each fund's units per day from its rows (its own splits applied); a quarter's leftover
  units are rounding (under $1, on its last day) or an exchange the statement doesn't date, put on the market day whose
  prices turn the units moved into the dollars shown (`how`: price within 0.5%, else closest, else the quarter's end; the units as that day counted
  them, before the fund's splits since: `movedOn`); the first statement's opening units come from its beginning balance and price when money was moved; a
  fund sold off entirely holds 0 from then (a 0-share row with that day's price), so rows credited to it later went on.
  Prices: a fund's own closes (`fetchDailyPrices` in `market/quotes.ts`; `readSplitRatios` un-adjusts them to the printed
  basis) scaled to its printed prices (a ratio exact on each printed day, straight between them); a fund without a
  ticker follows a listed class found by name (`searchFundSymbols`, `fundSearchQueries`) when it stays within 2% of the
  printed prices, else its printed prices joined by straight lines; the person may pick. Days run from the first
  statement's beginning to the day before the account's own history (first non-derived balance or holding snapshot), at
  most 92 days past the last statement (those carry its units: `carried`), never today. Writes (`finance/plan-import.ts`,
  `actions/plan-import.ts`): balances `source = 'statement'` on statement days (the printed balance) and `'priced'`
  between, holding snapshots under the account's own keys where a fund matches a holding by ticker or name
  (`planSecurityKey`), never over a day already there; rows dated before the account's first transaction become posted
  transactions `external_id = plan:<sha>`, `provider_category = investment:<type>` (a plan credit is a positive `fee`),
  categorized by rules, no transfer detection. One `import_batches` row of kind `plan` (details: dates, statement days,
  keys; no ids), one live per account: to add a quarter, Undo and import every statement again. Undo removes its priced
  and statement days, its holding snapshots and its rows. Editor access on a retirement or investment account in USD,
  not archived or merged away; 20 previews per 10 minutes per person, fetched prices kept 30 minutes in memory; only
  public tickers and fund names go to Yahoo. Books check: each import's days keep their balance and their holdings add
  up to it; ledger check: `plan:` rows belong to a plan import.
- **Email alerts:** `/import/email` (a tab beside Files, `components/import/import-nav.tsx`), for cards no
  aggregator reaches (Synchrony). Each person links their own alerts mailbox (`email_links`, one per user:
  IMAP host/port/username/folder, app password AES-GCM with AAD `email-link-password:<userId>`, in backup
  `SECRETS`, never sent back; saving signs in first). Everything on the page is per person: another's link,
  cards and emails are never read, whatever the role ("Unknown card."). `email/imap.ts` (`imapflow`, a
  `serverExternalPackages` entry; never this machine, and a private network's server only for an owner or admin: `mayUseLocalMail`,
  checked where the connection is made, `guardedLookup` in `http/destination.ts`): TLS 993 or STARTTLS 143, certificates checked, `EXAMINE` only (never
  STORE/EXPUNGE/send), `UID SEARCH` from the stored cursor (first look 60 days), 200 emails and 2 MB each
  per check, errors by kind (`MAIL_ERROR_TEXT`, never the server's text); a search the server refuses is a failed check (`foundUids`: the library
  answers `false`), so the cursor never passes an email nobody read. `email/message.ts` decodes
  (`postal-mime`) and hands out the text only on `read()`, after the sender check: nothing a stranger wrote is parsed before. `email/sender.ts` trusts only the
  topmost `Authentication-Results` (a mail service that writes none leaves the email's own on top, so the guide says to use one that does): DMARC pass for the
  From domain or a DKIM pass from one of the bank's domains, else "Not verified"; one that can't be read piece by piece, or with two DMARC verdicts, counts as none.
  Email text and headers are read in one pass (no pattern that can backtrack over a megabyte). Deterministic parsers per
  bank in `email/parsers/` (by sender domain; synthetic fixtures only); emails never go to the AI. An
  email naming a purchase is one only when it doesn't say otherwise (`synchrony.ts`): declined, or a subject asking
  about a charge, is `ignored`; the text alone asking, or a cancelled, reversed or disputed charge, is `unreadable`
  (so the person is told); "If … was declined" and "Didn't make this purchase?" at the foot stop nothing. Each
  email is one `email_messages` row (unique user + message key; outcome imported / duplicate / waiting /
  ignored / rejected / unreadable). A card (`email_cards`, bank + last four, per person) points at a manual
  account its person can edit (`cardAccountProblem`: checking, savings, cash or card, not archived or
  merged); until then its alerts wait. `email/ingest.ts` (`checkEmailInbox`, per-user mutex; job up to 5
  rounds per inbox): purchase/payment/credit → a posted transaction `external_id = email:<key>` that moves the
  manual balance like a hand entry (`shiftBalance`), unless the account already has the same amount within
  3 days (`pickDuplicate`: non-email rows, or another person's alert rows, not claimed by another email);
  a statement email → a balance `source = 'email'` (`recordBalance` in `finance/entry-balance.ts`: skipped
  when the day has a recorded balance; later copies and the current balance follow) on the day the statement closed, not the day
  the email came (`statementDay` in `email/plan.ts`: a printed closing date; else, within 7 days before the latest day possible, an
  imported statement's closing or the card's usual closing day (`cardClosings`); else that latest day: due date − 23 days, by
  Synchrony's agreements, and never after the email). Then transfers and
  derived balances. A statement or CSV import *confirms* matching unconfirmed alert rows instead of adding
  them (`DuplicateMatch.alertId` → the commit's `confirm` list, re-checked by `confirmableAlert`; one that came after the
  preview (not in `known`) is confirmed too, and one deleted since has its row added: `settleAlerts`): status
  `reconciled`, joins the batch (so a PDF statement's checks count it on its closing date), takes the file's
  description, payee and category follow it unless `user_modified_at` is set, date and amount stay;
  before-values in `import_batches.details.confirmed`, Undo restores them. Alert rows can be deleted from
  Transactions until reconciled. Notices: a new card, a failing inbox (once a day; a network failure only
  after 24 h without success), unreadable alerts (once a day).
- **Balance history:** `src/lib/finance/balance-history.ts` (cron-safe). Real balances (sync, cron,
  manual, statement, CSV balance imports, estimates) are anchors (a sync never replaces one a statement, balance file or statement
  email gave for the day: `STATED_SOURCES` in `providers/snapshots.ts`; it only moves the current balance); each earlier day of a checking, savings,
  cash or card account gets `next anchor − posted transactions in between` as `source = 'derived'`.
  Derived rows never overwrite a real one and are rebuilt whenever the account's transactions or anchors
  change (sync, import, undo, merge, account type change, nightly). Investments and loans keep only real
  balances; the net-worth series counts an account at its earliest known balance before its history starts.
- **Home values:** `src/lib/property/` (cron-safe). Zillow and Redfin have no API and forbid automated
  reading: never scrape them; the balance dialog only links to them. Estimates come from RentCast's AVM
  with the household's own key (`valuation_settings`, AES-GCM, AAD `valuation-api-key:<householdId>`,
  set by owner/admin, never sent back). RentCast bills lookups past its plan instead of refusing them,
  so every lookup first takes one from the household's monthly cap (atomic counter; a non-200 answer
  gives it back). Only the address leaves the server. Property details live in
  `accounts.metadata.property` of manual real-estate accounts (written with `jsonb_set`); an estimate
  sets the balance and a `source = 'estimate'` snapshot. What changes part of the details reads them again under the account's lock
  (`changeProperty`), since a lookup takes a while. The daily job re-values `autoValue` properties
  30 days after their last estimate (a failure waits 7).
- **Backups:** `src/lib/backup/` — the household backup is exact `jsonb` text per table (never through JS
  numbers), gzipped, AES-256-GCM with a key from the owner's passphrase alone (scrypt), so it restores on
  any server. Values encrypted with `APP_ENCRYPTION_KEY` (TOTP secrets, provider configs, connection
  credentials, AI key, RentCast key, PSA key, Paperless tokens, email app passwords) also travel decrypted inside the file and are re-encrypted with the restoring
  server's key after the rows are inserted (`SECRETS` in `backup/household.ts`; a new encrypted column
  belongs there). Restore replaces the household in one transaction, after checking that every row carries the
  manifest's household and exactly one *active* user is owner, the users table carrying its role column (`checkBackupOwnership`;
  the same owner count again in SQL after the inserts); references kept in JSON (rules' accounts, categories and split parts,
  an import's accounts, statement and confirmed rows: `JSON_REFERENCES`) may not name another household's row
  (`checkJsonReferencesStayInside`; a dangling id is left alone); every single-column
  foreign key must point at a row of the restored household (`checkReferencesStayInside`, read from `pg_constraint`),
  else it rolls back. Making, restoring or scheduling a backup takes the owner's password and, with 2FA on, a code
  (`confirmBackupPassword` in `auth/reauth.ts`: the sign-in lockout counts wrong tries); restore re-checks the file's bytes
  against `MAX_BACKUP_BYTES`. Columns a backup lacks take their defaults. A migration that changes stored rows
  also gets an entry in `ROW_UPGRADES` (`backup/upgrades.ts`, a test finds a missing one): a restore does it to an older backup's rows (`upgradeRestoredRows`, by
  the manifest's `migrations`, last in the transaction), since a new server ran that migration while empty. `transactions.version` isn't kept by a restore:
  linking transfers and adding split parts move it. An encrypted value this server can't open stays as stored and is named, never shown (`unreadable`: the
  manifest, Check, the download's `UNREADABLE_HEADER`, the nightly run and a notice). A new household-owned table must
  be added to `TABLES` (FK order). "Export my data" (`data/export.ts`) is DAL-filtered readable JSON.
  Receipt, collection photo and collection cost receipt *files* are not in the backup (only their `transaction_receipts` /
  `collection_photos` / `collection_receipts` rows): see Receipts. `collectible_prices` is global, like the quote cache.
  **Nightly backups** (`backup/scheduled.ts`, owner opt-in): the same file, written to `BACKUP_DIR`
  (`/backups`, a host-mapped folder) with the passphrase stored encrypted (AAD
  `backup-schedule-passphrase:<householdId>`) in `system_settings` key `backup_schedule:<householdId>`:
  deliberately not a household table, so the passphrase never travels inside a backup and a restore never
  turns schedules on. Each file is written as `.partial`, reopened from disk and checked
  (`verifyHouseholdBackup`), renamed, then older ones pruned (`backup/retention.ts`: newest per day for
  `BACKUP_KEEP_DAILY` days and per week for `BACKUP_KEEP_WEEKLY` weeks, own file names only; while a run has unreadable keys, the newest file without
  any stays too: `lastComplete`). Members are
  notified on on/off/passphrase change, not nightly; failures notify the owner once a day.
- **Merged accounts:** `src/lib/finance/merge.ts` (cron-safe). Duplicate feeds of one real account are
  hidden *sources* (`accounts.merged_into_id`) of a kept account; they keep syncing. The sync engine routes
  their transactions into the kept account (`merge:<sourceId>:<id>` external ids, `transaction_aliases` maps
  each feed id to its row, amount + ±3-day matching keeps shared ones once) and the newest balance wins.
  Matching is `matchTransactions` (`finance/feed-match.ts`, plain): amount and date decide, and names speak against a match only when
  they clearly differ (`differentNames`): then the same day, or two names already seen together on this account
  (`namesSeenTogether`), or left over like that at two different amounts. `transaction_aliases.import_batch_id` (migration 0039) keeps the import a
  matched row of the feed came from: unmerging gives the row back to it, and Undo ends the link. `transaction_aliases.reported` (migration 0036; null = linked before)
  keeps what each feed itself said of a shared row, refreshed by its syncs, so unmerging gives a copy its own date, amount and
  words back (`asReported`: nothing of the other's category or notes when the names clearly differ) and History can show it.
  Suggestions (`finance/duplicates.ts`, plain): same last digits; two of one connection count as different accounts
  only when their different balances were reported within a day of each other (some card banks list all of a
  person's cards under each of their store logins, so one card arrives several times at old balances).
  Only the creating feed rewrites a row, and its late "pending" never takes back what another feed has as posted: the feed that has a charge posted owns
  its row, the other's link says pending (`keepAsLink`). `transactions.was_pending` (migration 0040) = this row already answered a pending charge, so no other
  one is given to it. When it takes the row back
  (or its import is undone, or the hand entry deleted), the row becomes the other feed's (`handOverShared`): call it before deleting rows a feed may
  share. A pending charge that posts under a new id keeps its row (`takeOver` in the sync engine). Sync persistence and merge/unmerge/promote hold
  `lockAccountGroups` (per-household advisory lock); what rewrites whole accounts then takes `lockAccountRows` once, for all of them, in id order.
  Removing a connection calls `handOverGroupsOf` first. Its rows stay as `merge:<gone account>:…`, and an account that holds any is still
  matched like a group (`withRemovedFeeds`), since the feed that is left may list the same charge days later; a pending one nobody lists goes after
  the days a charge posts in (`dropLeftPending`, housekeeping). Unmerging takes back what the feed brought: rows an earlier-unmerged feed had made and
  only this one still reports, and the balances (`metadata.merged`: when, and what the kept account said itself; `takeBalancesBack`; gone after a
  promote). Ledger check: `left-by-a-feed`.
  What a person set belongs to the group: `promoteSource` carries the name, sharing, cash-flow choice, `metadata.card`/`debt`
  (`TYPED_DETAILS`: a new typed key joins it; the other keys are the feed's own), "not duplicates" and typed fund costs, and the
  daily holdings only to a feed that reports holdings. `repointAccountReferences` moves whatever stores an account's id (a new place joins it, JSON
  ones too); `"merged"` leaves goals' links and "all but this" filters alone, `"replaced"` moves them. Imports move
  (`moveImports`) only when their account is about to be deleted with its connection; after a plain switch they stay with
  their own feed, where Undo waits until it is the account shown again.
  `accounts.is_hidden` only leaves an account out of lists and pickers (still in net worth).
- **Transfers:** `src/lib/finance/transfers.ts` (cron-safe). `detectTransfers` pairs an outflow with the
  exact opposite inflow in another household account within `households.transfer_window_days` (greedy,
  smallest gap first; only two accounts one person owns or edits: `oneEditor`) after syncs, imports and merges, unless `transfer_auto_match` is off; `since` = the
  earliest new date, applied to the newer side of a pair. Whoever is told a count passes what it may cover: `accounts` (pairs with a side in
  these) after a change to some accounts, `editor` (both sides this person may edit) for "Match now" and the settings. `transfer_reviews` holds verdicts per pair
  (outflow, inflow) or per single row (partner null): `dismissed` always wins and auto-match skips it; the
  `ai_*` verdicts are hints only. People link, unlink and dismiss on `/rules/transfers` or from a
  transaction's menu (`actions/transfers.ts`): editor access on both sides, sets `transfer_user_set`.
  Whatever ends a pair from one side frees both: `releasePartners` (call it before deleting rows: the foreign key only clears the link),
  `dissolvePairsOf` (the rows stay) or `dissolvePair` (one row). A transfer flag a rule sets stays (`transfersByRule`). The partner's automatic flag goes, it waits for review without a
  category, and its history says "auto", never who did it (it may be another member's). No hand-written update of `transfer_pair_id`.
  Suggestions (`data/transfers.ts`) use only the viewer's accessible accounts; a pair shows only when both
  sides are visible.
- **Data coverage:** `src/lib/finance/coverage.ts` (pure) + `data/coverage.ts`, page `/accounts/coverage`
  (a tab beside Accounts). A transaction's origin is worked out, never stored: import batch with a `.pdf`
  file name = statement, other batch or `csv:` id = CSV, `email:` id = alert email (unconfirmed: a confirmed
  one is in its statement's batch), `manual:` id or a manual-provider account = by hand, else synced (`merge:<id>:` prefixes are looked through). Balance checks run only between
  consecutive *exact* balances (`statement`, `import`) of cash and card accounts: the posted
  transactions in `(from, to]` must equal the change to the cent; sync/cron balances never enter one.
  A PDF statement's rows count on its closing date there (`statementDays`: stored closing, else the
  first exact balance on or after its newest row), the way the statement adds them up.
  A quiet month (cash/card, between the first and last transaction months, no transactions and no
  non-exact balance) is a gap unless a passing check covers it; one inside a failing check is named in
  that check instead. Cron copies of a manual account's balance aren't data. Derived balances below zero
  are flagged on checking/savings/cash only. Freshness (`feedHealth`): a connection is `reauth` at once,
  `stale` after 72 h without a success, `failing` when its last sync failed but one succeeded within 72 h
  (not stale: a network blip), `paused` when disabled; an account takes its healthiest feed (own
  connection or merged sources); an imported account is stale after 35 days. A broken connection is
  listed once on the page however many accounts it feeds, and Overview's `StaleDataNote`
  (`getStaleSummary`) counts connections. No free-text provider errors on this page. Transactions accepts
  `?account=<id>` (with the month set through `setMonthAction`) for deep links.
- **Cash flow accounts:** `accounts.count_in_cash_flow` (migration 0031; null = by class: `investment` and `retirement`
  are left out, every other class counts; `finance/cash-flow.ts`, plain: `countsInCashFlow`, `cashFlowAccounts`,
  `storedCashFlowChoice` stores null when the choice is the class's default). Owner-only, in the account's Settings
  (`updateAccountSettingsAction`). Left out: `lineItemsSql` itself (`cashFlowAccountSql`, so Overview, Budget,
  every report, watchlists, digests, budget goals and the card buffer), the report pages' accounts (`base()`: choices,
  Fees), the household split, the review queue (Overview, Quick review, palette, Learning, the AI categorizer) and
  recurring suggestions. Not touched: net worth, Investments, Goals that follow balances, Taxes, the forecast (cash
  classes only), alerts. Transactions marks each account (`countsInCashFlow`) and hides those rows until "Show N not
  in cash flow" or the account is picked (`inCashFlowView`). Books check: the rule written in SQL apart
  (`COUNTS_IN_CASH_FLOW`) in its plain totals and Fees, and left-out accounts reach no total, queue or suggestion.
- **Currencies:** every total is in `households.base_currency`; nothing is converted. An account in another currency
  (`AccessibleAccount.foreign`, set only by `listAccessibleAccounts` / `requireAccountAccess`) is in no total: `countsInCashFlow`,
  `countsInNetWorth` (`finance/cash-flow.ts`) and `cashFlowAccountSql` say no, and Investments, goals, Taxes, Bills & income,
  Subscriptions and Cards leave it out of their sums; its bills show in its own currency (`otherCurrency`). Pages with totals carry
  `OtherCurrencyNote`. A new sum over accounts applies the rule, a new amount on screen passes its `currency` (`Money` and
  `formatCents` fall back to dollars). Accounts kept by hand are always in the household's (never leave the column's default to
  decide), and follow it when an owner or admin changes it (`changeHouseholdCurrency`; migration 0037 for older ones). A quote
  prices a holding only in the holding's currency (London's pence are stored as `GBX`); RentCast and collection prices are dollars
  only. Known limits: a transaction or holding whose currency differs from its own account's counts as the account's; a feed's unit that isn't
  three letters ("SHIB", a web address) reads as dollars (`currencyCode`).
- **Reports:** `/reports` (Cash flow, Categories, Year over year, Merchants, Flow, Custom). Pure math in
  `src/lib/finance/reports.ts` (`viewAmount` mirrors `classifyFlows`, so a report's month always equals
  Overview's), CSV in `finance/report-csv.ts` (text quoted, formula-looking cells get a leading `'`, money
  as plain decimals), reads in `data/report-pages.ts` (from `listAccessibleAccounts` + `getCategoryIndex`;
  archived accounts left out, as on Overview). The month picker sets where a report ends and `?period=`
  how far back; months before the first transaction are dropped (the page says so) and a current month
  is "so far": drawn lighter, out of averages and off the savings-rate line. Other members' personal
  categories pool into one masked row per member that never carries their ids (no drill-down).
  Merchants group by `merchant_key`, else payee; one whose refunds beat its spending is no row but in the total (`givenBack`, said under the list and
  under Overview's donut), so both equal Cash flow's expenses. `/api/reports/export?report=` serves each report's CSV
  for the same cookies. Transactions accepts `?category=<id>` for drill-downs.
- **Flow:** `/reports/flow` (`?period=` month default, 12m, ytd, year: `FLOW_PERIODS`). `moneyFlow` (`finance/money-flow.ts`,
  pure) turns Cash flow's figures into the Sankey's two sides (income, uncategorized in, refunds, from savings, from
  balances → bills, everyday, uncategorized out, set aside, paid back, left over), both equal to its total. The treemap is
  the Categories spending matrix by group (hue = the group's index among the viewer's fixed/variable groups, `--cat-1..6`);
  a category whose refunds beat its spending is listed beside it, off the tiles. Books check: Flow = Cash flow for each of
  the last 12 months and 12m, sides equal, treemap = Categories.
- **Custom reports:** `/reports/custom`. A definition (`finance/custom-report.ts`, plain: view, period, groupBy, four
  `FilterList`s of `only`/`except` values, at most 100 each; tags lowercased, `tax:` ones dropped) travels in `?r=`
  (only what differs from `DEFAULT_CUSTOM`), a saved one as `?report=<id>`, an open row as `?drill=<key>`. Lines come
  from `lineItemsSql` (split parts, `t.tags`) and count through `viewAmount`. Row keys: category rows by `rowIdentity`
  (another member's personal categories: one masked row, `drill: false`, never listed), `group:`, `merchant:`,
  `account:`, `tag:` / `tag:none`, `month:`. A line with several tags counts under each (`overlaps`, said on the
  page). Choices (`getCustomChoices`): accessible accounts, the viewer's categories (family ones only in the family
  scope), the top 300 merchants and 200 non-tax tags over 730 days. Drill-down lists at most 500 lines. Books check: no
  filters = Categories, by category and by group, every view and scope.
- **Saved reports & watchlists:** `saved_reports` (migration 0019; backup `TABLES`, "Export my data" with accounts limited
  to the export's and categories by name). `scope` family: any member edits, it runs over the "family" scope, and on save
  every filter value must be one of the family choices; personal: `owner_user_id` only (another's is "Unknown report."),
  it runs over the scope stored in `definition.scope`. An account in it the viewer can't see reaches the browser as `"unseen"`, never its id. `target` (`{cents, direction: under|reach}`) makes it a
  watchlist: `getWatchlists` (`data/saved-reports.ts`, cron-safe, at most 12) runs each over its own period ending at
  the month picker's month; `watchStatus` (`finance/watchlists.ts`, plain) gives the state, what's left and the pace
  (only while the period runs: target × days so far ÷ days, over the period as asked for, `ReportRange.whole`, not cut to the first transaction). Overview's `watchlists` card shows only for someone with
  one. Actions in `actions/reports.ts` (50 reports per person or household).
- **Auto-fill's average** (`trailingAverage` in `finance/budget.ts`): the three months before, only those the scope's accounts have history
  for (the first transaction of its cash-flow accounts); the month it starts in counts when it starts in its first week, or is all there is. The current month never
  counts: next month's fill uses the three full ones before it.
- **Budget year:** `/budget/year` (a tab beside Budget; `?show=` used, budgeted, diff). `budgetYear`
  (`finance/budget-year.ts`, pure) lays the Budget page's months side by side for the picked month's year, with a year
  to date through it; a rollover's carried-in money isn't counted; diff = budgeted − used (income: used − budgeted).
  CSVs (`finance/budget-csv.ts`, the report CSV rules) at `/api/budget/export?period=month|year`, the month one also
  beside Auto-fill. Books check: the year = its twelve months.
- **Manual transactions:** "Add transaction" on Transactions, or an account's menu
  (`/transactions?account=<id>&add=1`), into any account the person can edit (not archived, not a merged
  feed). They carry `external_id = manual:<uuid>` (`isManualEntry`), so no sync or import touches them,
  Data coverage counts them as by hand and they raise no large-transaction alerts. The uuid is the open form's (`entryId`, `randomId`: `crypto.randomUUID`
  is missing on http pages): a try whose answer was lost finds its row (`isSameEntry`, under an advisory lock on the id) and is
  confirmed, never added twice; other details under the same id are refused. Only they can be
  edited (amount, date, account, payee, category, notes) or deleted (`actions/manual-transactions.ts`;
  unconfirmed `email:` rows may be deleted too); synced and imported rows are excluded instead. Typed input is checked by `finance/entry-input.ts`
  (plain, browser + server): two decimals at most, not in the future, at most 20 years back. Balance
  (`finance/manual-entries.ts`, `planBalanceShift`): in a manual checking/savings/cash/card account an
  entry moves the copies (`cron`/`sync`/`seed`) from its day up to the next recorded balance (a count,
  import, statement or estimate, which already counts it), and the current balance only when nothing was
  recorded after it. Changing or deleting one goes by what came after it was added (`changeEntryBalance`, see PDF statements), called
  before its row changes. Synced accounts and valued
  manual ones (investments, loans, property) keep their balance: the entry only shapes derived history.
  Changing the amount, date or account unlinks a transfer pair; every save re-detects transfers and
  rebuilds derived balances. One in a locked statement keeps its amount, date and account and can't be deleted.
- **Statements (locks):** `/accounts/statements` (a tab between Cards and Data coverage; `/accounts/statements/reconcile`
  for one account). `reconciliations` (migration 0021: account, `period_start`, `closing_date`, opening/closing balance
  in the stored sign, `import_batch_id` for a PDF, locker; unique account + closing) and `transactions.reconciliation_id`
  (FK, set null). Not the `reconciled` status, which is an import confirming an alert email. Checking, savings, cash and
  cards (`RECONCILE_CLASSES`), not archived, hidden or merged away; editor access locks and unlocks. Rules
  (`finance/reconcile.ts`, plain): a lock needs opening + ticked = closing to the cent, posted rows only, a closing not in
  the future, at most 366 days and 2,000 rows; after the first, a statement starts the day after the last closing and
  opens at its closing balance; only the newest unlocks. Balances are typed as printed (`printedToStored`: a card's
  owed is positive). The view lists rows from 60 days before to 10 days after the period; the period's start ticked.
  A PDF import stores `details.statement` (`{accountId, dates, opening, closing}` in the stored sign); a PDF statement
  after the last lock with both balances locks in one click (`lockPdfStatementAction`: its batch's rows + rows dated in
  its period of no separate statement, `preTicked`), else the reconcile view opens with its dates and balances; PDFs
  lock in order (`waitingBefore`). An older import that kept no opening (its opening day already held the previous
  statement's closing, so none was recorded) opens at the closing of the statement right before it, a PDF's or a lock's,
  when that one is known and closed at most 40 days earlier (`openingFromPrevious`); a closing with no known start
  covers the month up to it (`monthBefore`). The DB trigger `dm_transaction_lock_guard` refuses deletes and amount, date or
  account changes on locked rows (session `dm.lock = off` for deliberate paths: deleting a manual account or a
  connection, restore, promote; `isLockedError` → a plain message in `runAction`). What keeps a lock: the sync engine
  never rewrites or removes a locked row (a different amount/date or a removal is logged once as `held`; a replacement
  id is given to the row, `holdReplacement`), import Undo refuses, a merge keeps only an account with statements,
  unmerge copies locked rows to the feed instead of moving them, promote moves the statements, `invert_sign` refuses.
  Reads `data/statements.ts` (cron-safe), actions `actions/statements.ts`. Books check: each adds up, they follow each
  other, locked rows are posted in their statement's account (never a merged feed), each person's tab shows only
  accounts they can see, with all their statements.
- **Change history:** `transaction_changes` (migration 0021): actor kind (`person`, `sync`, `import`, `email`,
  `merge`, `rule`, `ai`, `auto`, `system`), user, field, old/new jsonb, `held` (a bank change not applied). Written by
  the trigger `dm_transaction_change_log` (payee, category, amount, date, account, status, split, transfer, excluded,
  notes, tags, lock) from the transaction-local `dm.actor` (`kind` or `kind:<userId>`; `quiet` records nothing; unset =
  `person` when `user_modified_at` is set, else `system`). Every write path names its actor (`src/lib/db/actor.ts`:
  `setActor`, `asActor`, `quietHistory`, `movingLockedRows`, `allowLockedChanges`); split parts and held changes
  are logged by the app (`finance/history-log.ts`). A new write path to `transactions` sets an actor. One DB
  transaction = one `changed_at`, so its changes group. "History" in every row menu (the eye button on view-only rows):
  `data/history.ts` (cron-safe), `loadTransactionHistoryAction` (viewer access), newest 200; names as the viewer may
  know them (another's personal category masked, "an account you can't see"). Both tables are in backup `TABLES` (restore
  is quiet and bypasses the lock) and "Export my data" (statements of the exported accounts, each row's `history`).
- **Row versions:** `transactions.version` (migration 0032): the trigger `dm_transaction_version` adds one on every
  update that changes anything besides `updated_at`, and ignores a version the update sets itself. Split parts are part
  of the row (migration 0033): statement triggers on `transaction_splits` (`dm_split_parts_version`) move the parent's
  version through the transaction-local `dm.parts_changed` flag, so a rule re-splitting a row counts. Dialogs send the
  version they showed (`TxView.version`); hand-entry edits and deletes (`lockEntry`) and split saves lock the row and
  refuse a moved version with `CHANGED_MEANWHILE` (`finance/row-version.ts`, `sameVersion`). The page behind an open form
  reads the rows again (a new category made in the form is enough), so a form sends `versionShown`: the newest version only while the row still says all the
  form began with. The notes dialog sends only what was changed
  there, with the notes and tags it showed (`shown`): refused (`NOTES_CHANGED`) when the same one says something else by now, whatever else moved.
  Quick edits (category, payee, the household split) stay last-write-wins. An action takes `BULK_LIMIT` (500) rows; the browser sends more in
  turns (`inBatches`, `src/lib/in-batches.ts`), each saved whole or not at all, and says how far it got.
  Locks on several rows are taken in id order: `lockTransactionRows` (`finance/row-locks.ts`, FOR UPDATE, a pair's partner
  included) in the bulk actions (exclude, reviewed, categorize, household split, transfers, rule replay), and the 0033 trigger
  locks the parents `ORDER BY id FOR NO KEY UPDATE` before it touches them (NO KEY so foreign-key checks don't wait). Actions
  return the post-trigger `version` (`{ version }`, bulk `{ versions }`) and revalidate `/transactions/review`; Quick review
  keeps those (`reportedVersion`, `newerRow` in `review-queue.ts`) so a dialog opened after a step sends the version it shows;
  after a dialog or menu action it always reads the touched rows again (`reloadIds`, `mergeReloaded`).
  "Run rule now" refuses rows whose version moved since it read them. A split row is never one side of a transfer: merge folds
  and the sync engine dissolve an automatic pair before a split lands on a row (a person's pair stays and the split doesn't
  follow; the sync engine's two carries both go through `carrySplitTo` in `finance/splits.ts`, which says `kept-transfer` when the row stays a
  transfer), nor does a rule, an import's Undo or the AI put a split or a category on one or a category on a split row, and a pair follows a feed row
  to its kept twin only when the twin fits (same amount and currency, posted, unsplit).
- **Accounts that take writes:** `requireActiveAccount(auth, id, level, text?)` and, inside the write's transaction,
  `recheckActiveAccounts(tx, ids, text?)` (share locks; `InactiveAccountError`) in `auth/access.ts`; the rule itself is
  `inactiveReason` (`finance/account-state.ts`, plain: merged before archived; `INACTIVE_ACCOUNT_TEXT`). Hand entries,
  imports (and Undo), PDF statement locks, hand-entry edits and deletes, balance and sign changes, alert emails
  (`cardAccountProblem`, then the recheck), holdings, property, collections and their photo and receipt uploads use it.
  FOR UPDATE before FOR SHARE in one transaction (a share lock upgraded later deadlocks). Collections lock their account,
  then their items, in the actions and the price job alike; an item's save and sale send what the window showed (`shown`), refused when it moved.
- **Errors in logs:** `loggableError(err)` (`src/lib/log-error.ts`, plain): name, message without the `params:` part
  Drizzle appends, cause, Postgres code/constraint/table/column and up to 15 stack frames. Never log a Drizzle error
  object itself (its message and `.params` carry the query's values). `runAction`, the sync engine, alert-email
  ingest and the upload routes use it. What the framework logs itself (a failed page render) goes through `keepValuesOutOfTheLog`, which wraps the console at the start. Outbound fetch failures are named by kind (`fetchFailureKind`,
  `FETCH_FAILURE_TEXT` in `src/lib/http/fetch-failure.ts`: timeout, redirect, dns, refused, tls, network); SimpleFIN
  and the AI endpoint refuse redirects and show only the kind or the HTTP status, never a body.
- **Receipts:** photos and PDFs on transactions (`transaction_receipts`: household, transaction cascade,
  uploader, file name, type, size, SHA-256 unique per transaction; in backup `TABLES`, rows only). Files at
  `RECEIPTS_DIR/<householdId>/<receiptId>` (no extension; `/receipts` in the image, a host-mapped folder;
  `./receipt-files` outside Docker, a name that can't collide with `src/lib/receipts` in an ignore list).
  `receipts/store.ts` (cron-safe) writes `.partial` + fsync + rename and refuses uploads while the folder is
  missing, not writable, under 200 MB free, or not mounted inside a container (`storage/folder.ts`
  `folderStatus`, shared with nightly backups; `mounted` is only judged inside a container). The browser
  re-encodes images to JPEG ≤ 2400 px (`receipts/prepare.ts`: no EXIF/GPS); `POST /api/receipts`
  (same-origin, editor access, 404 for what the person can't see, 403 for viewers) types the bytes
  (`sniffReceiptType`: JPEG or PDF only), strips JPEG APP1/APP13/COM again, 10 MB and 10 per transaction (counted
  again under the transaction's row lock at insert; collection photos likewise under the item's).
  `GET /api/receipts/[id]` = viewer access (else the same 404 as a missing id; 410 when the file is gone),
  `storedFileHeaders` (`receipts/format.ts`) for all three file readers: only JPEG inline (sandbox CSP), a PDF always an
  attachment under `sandbox; default-src 'none'`, any other stored type `application/octet-stream`, `nosniff`, `private, no-store`;
  the upload routes write the file after the row's checks pass inside one transaction and delete it again if the transaction
  fails before commit;
  `api/receipts` is outside the proxy matcher. Viewing follows the transaction,
  so a personal account's receipts never reach another member. Never sent to the AI, no OCR (a collection's cost receipts and
  card photos are the exceptions, read in the browser only: see Collections). Carry-overs:
  a pending row that posts under a new id stays the same row, receipts included (sync engine; when the posted row was here
  already, `giveToPosted` moves them before Plaid's `removed` one goes), and a merge fold moves them. Deleting a manual row deletes its files at once; any other lost row leaves its
  file for the hourly sweep (`sweepReceiptFiles`, 30 days, so a restore can find them). Settings → System
  shows the folder.
- **Categories:** `/budget/categories` (a tab beside Budget, `components/budget/budget-nav.tsx`) and
  "New category…" / "Manage categories" at the foot of every category picker. Actions in
  `actions/categories.ts`, reads in `data/categories.ts`, name rules and group kinds in
  `finance/category-edit.ts` (plain, browser + server). Any member may add, rename, move, hide or delete
  family categories and groups (as anyone may budget them); personal ones only their owner, and another
  member's personal group or category is answered "Unknown", never confirmed to exist. A category moves
  only between groups of the same ownership; names are unique per group whatever the capitals. Delete
  only when nothing uses it (transactions or splits in anyone's accounts, rules, recurring bills, budget
  targets), else hide it (it stays on what uses it and leaves the pickers); the refusal never says where
  it is used. Merchant memory pointing at a deleted category goes with it. Starter groups can be renamed,
  not deleted; a group is deleted only when empty. A group's kind decides where it counts in the budget.
- **Rule patterns** ("matches pattern") run on RE2 (`finance/regex.ts`, re2js: time grows with the text alone), so no lookaheads, lookbehinds or
  backreferences: `regexProblem` says so when one is saved, and a saved one that can't run matches nothing and is named on Rules. Never
  `new RegExp` on what a person typed.
- **Split rules:** a rule's actions may hold `split` instead of `setCategoryId` (`RuleSplit` in `db/schema/types.ts`,
  `ruleSplitSchema` in `finance/rules.ts`; no new column): `percent` parts in hundredths of a percent adding up to
  10,000, or `fixed` parts in positive cents plus `restCategoryId`; at most 10 categories, each once.
  `planRuleSplit` (`finance/rule-split.ts`, plain) shares a charge of either sign to the cent (largest remainder),
  or gives one category: a one-cent or zero charge goes to the largest part, fixed amounts over the charge send all of
  it to the rest's category marked for review. `categorize()` returns `split`; every insert path (sync engine
  `buildInsert`, CSV/PDF import, alert emails, hand entries) writes the row `is_split = true`, `category_id = null`,
  then `insertPlannedSplits` (`finance/splits.ts`). A sync carry (a pending row's split or category) and a file's own
  category win over a rule split. `ruleEffect` re-splits only a row that isn't split or that a rule split with other
  parts; a person's split (`categorized_by = 'user'`) is never touched, so running a rule twice changes nothing.
  Category delete checks and rule counts look inside `actions.split` too.
- **Quick review:** `/transactions/review` (buttons on Overview's Needs review card and on Transactions, and the
  palette; no menu item). `getTransactionsPageData(…, { review: true })` = every `needs_review` row of the scope's
  accounts (`REVIEW_LIMIT` 500, said when cut). `quick-review.tsx` keeps its first queue and a snapshot of each row
  (`review-queue.ts`, plain), so an accepted row that leaves the server's list stays for Undo; steps are optimistic
  and roll back on an error; one still on its way counts for the next (`withOpenSteps`), so each undo takes back its own. Undo = `restoreReviewStateAction` (editor access; category, `categorized_by`,
  `needs_review`, `is_excluded`, transfer flags as they were; refuses a category the person can't set and transfer
  flags once the row has a pair). Keys are ignored in inputs, dialogs and menus; swipes only for touch pointers.
- **Command palette:** `components/shell/command-palette.tsx` in `app-shell.tsx`; Ctrl/Cmd+K toggles it, `/` still
  focuses search. Pages from `palette-pages.ts` (plain; System only for owner/admin). Accounts, categories, merchants,
  syncable connections and the review count come from `loadPaletteAction` → `data/palette.ts` (current scope,
  DAL-filtered: accessible accounts that aren't hidden, the person's category choices, the 200 most used payees of
  those accounts over 365 days), fetched on first open and kept 60 s per scope. `paletteMatch`: every typed word a
  substring, no scattered-letter matching. Sync now runs `syncConnectionAction` one connection at a time and shows
  only counts (never connection names or provider text).
- **Overview layout:** `users.overview_layout` (jsonb, null = default; migration 0018), read and written only for the
  session's own user (`getOverviewLayout` in `data/overview.ts`, `saveOverviewLayoutAction` in `actions/ui.ts`; the
  default is stored as null). `finance/overview-layout.ts` (plain): card ids, default, `normalizeOverviewLayout`
  (unknown ids and repeats dropped; a card a stored layout lacks joins at its default place, at its default width).
  A new Overview card needs an id in `OVERVIEW_CARDS` and an entry in the page's `cards` map (null = not shown, e.g.
  `watchlists` for someone without one). Wide = two of three
  columns from `xl`. Backups carry it with `users`.
- **Investment performance:** the card at the top of `/investments` (`?period=` 1m, 3m, ytd, 1y default,
  all). Pure math in `finance/performance.ts`, reads in `data/performance.ts` (from
  `listInvestmentAccounts`, i.e. `listAccessibleAccounts`; derived balances never used). Per account:
  with holding snapshots, growth = price moves on the shares already held (`marketMove`: quantity
  changes are buys or sells at the day's price, a split is detected and passes through, gaps over 7 days
  count no move, a holding at 0 shares with a price was sold at that day's price) + income + fees, and money added =
  the change in value − growth, so unreported deposits still count as added; balance-only accounts count classified
  flow transactions (`classifyActivity`: linked transfers, contribution/deposit/withdrawal types; income types include
  capital gains however spelled) as added and the rest as growth. An account
  first recorded inside the period opens at its first balance ("tracked since"), never as growth.
  start + opened + added + growth = end, exactly. Return = Modified Dietz (flows at end of day),
  annualized only when the span is over 366 days. With nothing invested at the period's start, the return begins
  with the first money in, which is its start (`returnStart`; the chart is drawn from the first tracked day whatever the return measures): money present for 10 days of a year is measured over
  those days, never averaged over the year (that would read a 2% fall as −73%). Books check: every period that begins on
  or before the first tracked day gives the same figures, accounts and comparison included. Holdings show a period price sparkline
  (`charts/sparkline.tsx`) from `security_price_history`, else from recorded snapshot prices.
  **Market comparison** (`?vs=` sp500 default, us, world, bonds, 6040, none; `finance/benchmarks.ts`, plain): a
  total-return index from closes and dividends (level × (close + dividends gone ex since the last close) ÷ last close; a
  dividend on a day without a close counts on the next one), 60/40 rebalanced daily (each day's move = the weighted
  average of the parts' moves). The start value and each day's money added (`combinePerformance`'s `flows`, an opened
  account's first balance included) buy units at the last close on or before that day; both sides are valued at
  `asOf` = the fund's newest close, at most today, and their returns are Modified Dietz from `from` to `asOf`. Floats
  inside, cents only where shown. Not comparable: `no_history` (no closes) or `starts_later` (its first close is after the
  money's first day). `ranOutOn` = the first day more was taken out than the fund held. Performance's own figures never
  depend on it. Books check: the comparison's money in = start + opened + added and its "yours" = the end value, and
  Performance is unchanged, per period and fund.
- **Target mix:** the card under the allocation cards on `/investments`. `investment_targets` (migration 0024; backup
  `TABLES`; "Export my data" has the family's and the caller's own): one `family` row per household (any member changes
  it; the Family scope uses it) and one `personal` row per person (`owner_user_id`, only them, whatever the role; All and
  Personal use it), unique (household, scope, owner) NULLS NOT DISTINCT, a check that only personal rows have an owner.
  `weights` = basis points by `ASSET_CLASSES` label adding up to 10,000, `band_bps` = how far off counts as off
  (default 500). Reads `data/target-mix.ts` (cron-safe: `targetRowOf` is the access rule), actions
  `saveTargetMixAction` / `removeTargetMixAction` in `actions/investments.ts`. Math in `finance/target-mix.ts` (plain;
  the page plans in the browser): `planMix(byClass, mix, newMoney)` over every class held or targeted, in the fixed
  order; target dollars = `allocateCents(total + new money, weights)`; buy/sell = target − value (they add up to the new
  money, so to zero without it); new money alone = `allocateCents(newMoney, shortfalls)`, never a sale; `toReachCents` =
  the least whole dollars that bring every class to its whole-cent target by buying alone (0 when nothing needs to move, null when a held class has
  no share). Moves are shown to the cent. Books check: moves add up and land on the target, new money is spent exactly,
  and only the family's and the person's own target are read.
- **Fund costs:** the card under Target mix on `/investments`. A cost is an integer in parts per million of the value a year
  (0.03% = 300; `parseExpense`/`formatExpense`). Yahoo's comes with the monthly fund profile (`backfillProfiles`:
  `fundProfile.feesExpensesInvestment`, net ratio else the prospectus one) into `security_prices.raw.expensePpm` (absent =
  never asked, so an ETF or mutual fund without it is asked again at once; the quote refresh carries the key over).
  `holdings.expense_ratio_ppm` (migration 0025) is one typed by a person (`saveFundCostAction`: editor access on each
  holding's account, not archived or merged away; null clears it): it wins, and syncs never write it. A fund = Yahoo's
  quote type ETF/MUTUALFUND, else the feed's etf, mutual_fund or other (`isFund`); stocks, bonds, crypto, options and cash
  cost nothing. Math in `finance/fund-fees.ts` (plain; the page works it out in the browser from the page's holdings):
  a position's year = value × ppm ÷ 1,000,000 half up (none at or below zero); a fund of unknown cost is listed and left out
  of the figures; drag on known funds + other holdings, nothing added: `base × (1+g)^n` against `base × ((1+g)(1−p))^n`,
  p = the year's cost ÷ base. Books check: each fund's year = its holdings' values × their costs read from the tables, the
  parts add up, and a cost can be typed only on holdings of accounts the person edits or owns.
- **Dividends:** the card under Fund costs on `/investments`. Nothing new stored: `getInvestmentsPageData(auth, scope, today)`
  gives each holding row `dividends` (`DividendFacts`, `finance/dividends.ts`, plain) from `security_dividends` of the last
  `DIVIDEND_LOOKBACK_DAYS` (800; the schedule by the last 400 first, so a yearly one is seen twice) and the symbol's first stored close. `cash` = Yahoo's MONEYMARKET or the feed's cash
  (`isCashLike`: interest isn't listed); `unknown` = no quote symbol, or prices or dividends starting more than 7 days after a
  year ago (`dividendsKnownFrom`: the later of the first close and `historyStart`, from which dividends are stored).
  Schedule (`payFrequency`) from the median gap: 20-45 days monthly, 70-115 quarterly, 150-215 twice a year, 320-410 yearly;
  running = the newest payment within 1.5 periods; a payment less than half a period after the last is a special one, counted beside the schedule's. A year per share = the newest 12/4/2/1 payments of a running schedule
  (dates drift, so a plain 12-month window sometimes holds a 13th or 5th), else the payments after the day 12 months ago.
  Next ex-date = the oldest counted + 12 months (`shiftMonths`, last day of a shorter month), else the newest + one period;
  none without a schedule; before today = due. The page sums in the browser (`dividendSummary`): a position's year =
  shares × per share half up (`positionYearCents`, none for shares ≤ 0); yield over every known holding, those paying
  nothing included; yield on cost over positions with a cost above zero. Books check: each security's status against the
  tables, its counted payments summed in SQL (the newest, the schedule's count or the last 12 months'), each holding's year
  in SQL numeric, and the page's totals and yield from those.
- **Collections:** `/investments/collections` (a tab beside Holdings, `components/investments/investments-nav.tsx`;
  `?c=<account>`): cards, sealed product, coins, bullion. A collection is a manual `other_asset` account with
  `metadata.collection = true` (`isCollectionAccount`), so access, sharing, net worth, archiving and deleting follow the
  account; its balance can't be typed, its class can't change and `invert_sign` refuses it (Accounts' menu: "Open
  collection"). `collection_items` (migration 0028; enum `collectible_kind`): kind, name, set, number, grade, quantity,
  bought on, cost and other costs (cents, for the whole quantity), `values` (typed worths `{on, cents}`; "Worth today"
  adds today's when it differs), the sale (date, price, selling costs) and purchase/sale transaction links (set null).
  `collection_photos`: JPEG rows whose files sit beside receipts (`RECEIPTS_DIR/<householdId>/<photoId>`, the
  receipts' store, checks, metadata strip and limits; `POST /api/collection-photos`, `GET /api/collection-photos/[id]`,
  outside the proxy matcher; the hourly sweep knows their ids). Math in `finance/collections.ts` (plain): worth on a day
  (`valueOn`) = 0 before bought and from the sale day, else the newest typed worth on or before it, else the cost; gain =
  price − selling costs − cost − other costs, to the cent; held over a year = sold after the first anniversary (Feb 29 →
  Feb 28); a part sale splits the item (`splitItem`, `allocateCents`; the rest keeps the photos). Balance
  (`finance/collection-balance.ts`, cron-safe): every change replaces the account's snapshots with `source =
  'collection'` rows (where history starts = the day before the first purchase, not before the household's earliest
  other balance; each day the sum changes; today) and sets the current balance. A linked transaction shows only to
  someone who can see its account, with its receipts; choices (`collectionLinkChoices`) = the viewer's rows of the right
  sign (purchase out, sale in) within 30 days, not transfers, the closest amount first; the action checks the same.
  Taxes' "Collectibles sold" (`components/taxes/collectibles-sold.tsx`, `getCollectiblesSold`, CSV
  `/api/taxes/export?list=collectibles`, `collectiblesSoldCsv`) = the year's sales of the scope, a year or less apart
  from over a year (`soldInYear`); facts only. Both tables in backup `TABLES` (rows only); "Export my data" lists the
  items with their photos' names. Books check: each collection's balance = its items' worth on every day it could
  change and today, each item's and collection's figures = plain SQL, Taxes' list = the year's sales, and each person
  opens only the collections, items and photos they can see.
  **Prices and alerts** (migration 0029; USD households only, `setItemPricingAction` refuses others): an item's `pricing`
  (jsonb `ItemPricingState {pricing, follow}`) links a card printing (`tcgdex`: TCGdex's TCGplayer `marketPrice` per
  printing, else Cardmarket `trend`/`trend-holo` in EUR; `scryfall`: `prices.usd|usd_foil|usd_etched`, else EUR, by
  finish) or a metal by weight (`fineOzMicro` = weight µoz or µg × purity ppm, `parsePurity`: fraction, percent or
  fineness; half up, BigInt). `market/card-prices.ts` (cron-safe, `fetch` only: User-Agent and Accept, redirects refused,
  15 s, Scryfall spaced 120 ms / searches 500 ms; errors by kind, `CARD_PRICE_ERROR_TEXT`); searches send only the typed
  name and number, 30 per 10 minutes per person, editor access. Metals and EUR/USD: Yahoo front-month futures GC=F, SI=F,
  PL=F, PA=F and EURUSD=X through `refreshQuotes({ symbols, maxAgeMs, history: false })`. `collectible_prices` (global,
  not in backups): one row per (source, card id, printing, UTC day; metals `metal|<metal>|oz` per troy ounce), `usd_cents`
  = the dollar price used (a euro price × that day's rate at store time). `marketValues` (`finance/collectible-prices.ts`,
  plain) records a worth `{on, cents, market: {per, qty, day, key, fine?}}` = price of one × quantity when there's none,
  the quantity changed, or it moved ≥ 1% and ≥ 10¢ (`RECORD_MIN_CENTS`); linking forces one; a price older than 4 days
  (`PRICE_STALE_DAYS`) isn't used; a followed item's typed worth is ignored. Job `collectible-prices` (`market/collectibles.ts`):
  held linked items, each card fetched once a day (600 a run, stops when refused), worths recorded on each household's
  today with the items locked per collection, then `rebuildCollectionBalance`. Alerts: `collection_items.alerts` (jsonb
  `ItemAlert[]` `{userId, above, below, setOn}`), each viewer reads and writes only their own (`setItemPriceAlertAction`,
  viewer access; `myAlert` on the page); `getPriceAlerts` (cron-safe) → `alertCrossing` over the two newest prices after
  `setOn`, in each person's daily routine (pref `notify_collectibles`, dedupe `collectible:<item>:<side>:<day>`).
  **Cost lines** (`collection_costs`: kind `other`/`selling`, paid on, label, cents, optional receipt): with lines, the
  item's other or selling costs = their sum (`syncCostTotal`; the first line turns a typed total into a line of its own);
  a part sale splits each line (`splitLines`, `allocateCents`, zero shares dropped); unselling removes selling lines.
  `collection_receipts` belong to the collection's account (unique account + SHA-256, so one file serves several lines):
  JPEG (metadata stripped) or PDF beside the receipts, `POST /api/collection-receipts` (same-origin, editor access) and
  `GET /api/collection-receipts/[id]` (`collectionReceiptAccess`, else 404; sandbox CSP), outside the proxy matcher;
  removed once no line uses them (`receipts/collection-receipts.ts`), and the sweep knows their ids. **Read a receipt**:
  `import/receipt-ocr.ts` (browser) reads a PDF's text layer (`readPdfLines`) or OCRs a photo with tesseract.js
  (English LSTM, `workerPath`/`corePath`/`langPath` = `/ocr-assets`, copied from node_modules by `scripts/copy-ocr.mjs` on
  dev and build; never a CDN); `readReceiptText` (`import/receipt-text.ts`, plain) gives the total (a labeled total, else
  the largest amount, said so), the date and a label from the sender (`VENDORS`: graders PSA, Beckett, CGC, SGC, PCGS,
  NGC; USPS, UPS, FedEx, Pirate Ship; eBay, TCGplayer, PayPal); the person checks them before saving. Nothing is sent anywhere to be read. Taxes' Collectibles sold
  shows cost and other costs under the cost and sold-for and selling costs under the proceeds (CSV columns too). Books
  check: cost lines = the items' totals, each market worth = a stored price of its day (× fine weight for metals) ×
  quantity, and per person: receipts open only with the collection, each item shows only the viewer's own alert, the
  routine's alerts = the person's own on held items they see.
  **Scanning** (migration 0030): `collection_items.grader` (`GRADERS`: psa, cgc, bgs, sgc, pcgs, ngc, other) and
  `cert_number` (`normalizeCert`: spaces and dashes dropped, upper case, 4-20 letters and digits); DB checks: a known
  grader, and a cert only with a grader and quantity 1. A held cert twice is refused only when the twin is in a collection
  the person can see (`getAccountAccess`), so another's personal collection stays unsaid. Pure rules in
  `finance/card-scan.ts` (plain): `readCertBarcode` (a grader's URL by host, the longest 5-20 digit run; else one token
  with 4+ digits), `certPageUrl` (PSA, CGC, PCGS pages; others none), `parsePrintedNumber` ("a/b" or a lone number),
  `numberSpellings`, PSA's answer schema and mapping, the AI's answer reader. Label photos are read in the browser
  (`import/barcode.ts`): `BarcodeDetector` when present, else zxing-wasm with `zxing_reader.wasm` from `/ocr-assets`
  (`copy-ocr.mjs`; never a CDN). PSA (`market/psa.ts`, cron-safe): `GET api.psacard.com/publicapi/cert/GetByCertNumber/<cert>`
  with `Authorization: bearer <key>`, redirects refused, 15 s, zod-checked, errors by kind (`PSA_ERROR_TEXT`); the key is
  the household's (`collection_settings`, owner/admin, AES-GCM AAD `psa-token:<householdId>`, in backup `TABLES` and
  `SECRETS`, never sent back) and every lookup first takes one of `PSA_DAILY_LIMIT` (100, UTC day, atomic counter; a
  network failure gives it back). Only the cert number leaves. Raw cards: `findCards` in `market/card-prices.ts` (TCGdex
  by name, else sets whose official count = the printed total, newest 6, then the card by number; Scryfall by set code +
  number, else name); Pokémon TCG Pocket's cards (TCGdex series `tcgp`, a phone game's) are left out; card searches, PSA
  lookups and photo reads share the 30 per 10 minutes per person. **From a photo** is read on the device, for everyone:
  `import/card-ocr.ts` (browser only: tesseract.js from `/ocr-assets`, sparse text, a grey contrast-stretched page of at
  most 2000 px; a tilt of 0.5-12° measured from the read lines' baselines is turned straight and read again; a
  landscape photo is also tried turned both ways; with no number, the bottom band again, drawn from the photo's own
  pixels at 2400-3200 px wide). `readCardLines` (`finance/card-text.ts`, plain): the name = the top-most of the larger
  lines in the top 30% of the text found ("Evolves from…" and "Put … on the …" lines never; none rather than a word from
  lower down); the number from the bottom up ("a/b" with a digit total ≥ 15, OCR's | I \ L between digits read as "/";
  a promo "SWSH050"); Magic's set code beside EN (the dot read as • · * . , « »), its number on that line or above;
  Pokémon's cues win over "Wizards" (1999-2003 cards print both). `findCardFromPhotoAction` sends only the name, number
  and set code read (one lookup): `findCardsFromPhoto` (Pokémon by number + count and by name, else its longest word;
  Magic by set code + number and by name, else Scryfall's fuzzy name; the other catalog when the first finds nothing),
  ordered by `rankCardHits` (name similarity without accents or ex/V endings, +0.8 for the number, +0.3 found by number
  and count or set code; `best` = a clear lead). Pictures: `CardHit.image` is a path (`finance/card-images.ts`:
  `cardImagePath` takes only TCGdex's `assets.tcgdex.net/en/<a>/<b>/<c>` and Scryfall's front images) that the browser
  loads from `GET /api/card-images?s=&p=&v=low|high` (signed in, 240 per 10 minutes per person in memory;
  `fetchCardImage`: redirects refused, 15 s, ≤ 1.5 MB, WebP/JPEG/PNG by their bytes, `private, max-age=604800`, sandbox
  CSP), so the browser never contacts a catalog. `components/collections/card-search.tsx` (shared with the Market price
  finder) shows the matches as pictures beside the person's photo (an object URL, revoked when the finder closes), the
  best one outlined, and the picked card's large picture beside the photo. **Ask the AI** (`ai/card-photo.ts`), beside
  the finder once a photo was read: only with `ai_settings.identify_cards` (off by default) and an enabled AI with a
  model; the browser shrinks the photo (`prepareCardPhoto`, ≤ 1280 px), the server re-checks it's a JPEG, strips metadata
  (≤ 1 MB) and sends it once with the fixed `CARD_PHOTO_PROMPT` (temperature 0, JSON); nothing is stored and the guess
  only seeds the search, where the person picks.
- **Cash-flow forecast:** `/recurring/forecast` (a tab beside Bills & income, `components/recurring/recurring-nav.tsx`;
  `?days=` 30, 60 default, 90; `?everyday=0`; `?deposits=0`; `?account=`). One projection per checking, savings and cash
  account (not archived or hidden), never pooled. Pure math in `finance/forecast.ts`, reads in
  `data/forecast.ts` (cron-safe; worked out over the viewer's "all" accounts so the scope switcher only picks
  which accounts show). What moves a balance: unpaid tracked occurrences (up to a week late counts today);
  detected patterns, income included, that no series tracks or dismissed (another member's personal series
  doesn't hide one); card payments from linked transfer pairs (usual day = `usualDay`, the middle day with the month's end next to its start, each payment
  in the cycle whose usual day is nearest; first payment = the card's balance owed when it's at most twice
  the 3-cycle average, else the average); other repeating transfers (detected patterns both ways; money
  that keeps leaving for an account outside the forecast without a pattern is planned from its average);
  optionally everyday spending (90-day non-recurring, non-transfer outflows, one-offs of $1,000+ left out,
  spread to the cent) and usual deposits (the same for inflows: at least 3, the largest left out when it
  alone is over 40% of them; for pay too irregular to detect); and the viewer's paychecks (next entry); expected refunds only with
  `?refunds=1` (Refunds bullet). Bills charged to a card reach cash only through the card payment. A series with no
  account lands on its last payment's account, else the busiest checking of matching ownership. A card or
  account the viewer can't see only groups the payer's own rows: its name, balance and kind never show.
  Low-balance warnings (`low_balance`, prefs `notify_low_balance`, `low_balance_threshold_cents` default
  $100, `low_balance_days` default 14) only on a crossing: balance now at or above the line and forecast
  below it, or not overdrawn now and forecast below zero; dedupe `lowbal:<account>:<date>`, quiet for 7 days
  per account; Overview shows the same as a note. Warnings leave usual deposits out (they may come late, so
  a warning errs early) and link with `LOW_BALANCE_VIEW` (`deposits=0`) so the page shows that dip. The Recurring page's aside and "Lowest balance ahead" tile
  use the same engine (30 days); `RecurringPageData.forecast` stays for upcoming bills and reminders. Tiles over several accounts leave out what only moves
  between them (`movedBetween`).
- **Paychecks in the forecast:** `finance/paychecks.ts` (pure) plans pay from the *caller's own* paystubs (`loadPay` in
  `data/forecast.ts`, `data/paystub-rows.ts` cron-safe); another member sees that pay only as a detected deposit, and
  `ForecastData.pay` (the "Paychecks ahead" card) is the viewer's alone. Per employer: at least 3 regular stubs (gross and net
  above 0), the newest within 120 days, pay still running. Schedule from the pay dates; a payday on a weekend or bank
  holiday moves to the business day before (`finance/business-days.ts`: a holiday on a Sunday is kept on the Monday; for one on a Saturday banks stay open the Friday before). Gross = the two newest when they agree within 1%, else the middle one of
  the last six: raises, bonuses and overtime aren't guessed. Net = the newest check of that gross with the same 401(k)
  and Social Security standing (each counts up to the year's `PAYROLL_LIMITS`, starting over in January; within $100 of the
  deferral limit counts as reached; an unlisted new year borrows the latest), else adjusted by the tax the stubs show on
  the difference. A split's unchanged part is fixed, the rest takes what's left. Saved stubs whose deposit isn't here yet
  count at their own amounts; a part already deposited within `matchWindowDays` drops out; a payday ≤ 3 days past counts
  today. In the accounts it plans into, the payroll's past deposits (`payIds`: matched to a regular stub, or its merchant at
  ≥ 40% of the usual part) and tracked series (`isPaySeries`) leave detection, transfers and usual deposits, so pay is
  never counted twice; low-balance warnings count planned pay.
- **Subscription audit:** `/recurring/subscriptions` (a tab between Bills & income and Forecast). A subscription
  is a tracked series with `is_subscription` (an outflow on an account the viewer sees), or a detected fixed
  outflow pattern nobody tracks or dismissed whose payee looks like one (`looksLikeSubscription`) or whose
  category (family or the viewer's own) is named like "subscri" ("Found" until tracked). Its charges are its
  account's charges from that merchant at half to double the price, one per day, over `AUDIT_HISTORY_DAYS`
  (760, so a yearly one has charged twice before it renews; `findSuggestion` tries 403 then 760 days).
  Price steps (`finance/price-levels.ts`, plain): same price = within max(5¢, 1%), same sign; from 4 charges
  a lone charge before the last run is set aside (a prorated month), null past 2 levels (3 from 6 charges) or
  too many set aside. `detectRecurring` reads a stepped price as one fixed pattern at today's price. Pure
  audit in `finance/subscriptions.ts`: price = the latest level, a year = price × `PER_YEAR`, state active /
  stopped (`stillRunning`: gap ≤ 1.5 periods + tolerance) / paused; the next charge is the one after the last,
  even a few days late. Flags: `price_up` (rise within 365 days), `only_charge` (no other outflow on its
  account for 90 days, history at least that old), `duplicate` (related merchant keys on another account, or
  one account at the same price), `new` (first charge within 120 days, account history 60 days older),
  `renews_soon` (≤ 4 a year, within 30 days), `charged_after_pause`. "Keep it" sets
  `recurring_series.reviewed_at` (a found one is tracked first, scope from its account): flags that arose
  before it stay quiet, except `charged_after_pause`. "Track at $X" sets a stale tracked amount to the latest
  price. Reads in `data/subscriptions.ts` (cron-safe, `listAccessibleAccounts` of the scope); actions in
  `actions/recurring.ts`. Notices (type `subscription`, pref `notify_subscriptions`, daily routine): a rise
  within 14 days of its first higher charge (dedupe `subprice:<account>:<merchantKey>:<date>`) and a yearly or
  half-yearly renewal within 7 days (`renew:<account>:<merchantKey>:<date>`).
- **Fees:** `/reports/fees` (a tab after Merchants; `?period=` like the other reports, CSV `report=fees`). `detectFee`
  (`finance/fees.ts`, plain) decides by a `fee:<kind>` / `fee:none` tag first (`setFeeKindAction`, editor access, the row's
  menu or Transactions' "Fee kind"), then wording, then Plaid's `BANK_FEES_*` category. Kinds: interest, late, overdraft, atm,
  foreign, account (`FEE_KINDS`, fixed order). Wording needs a fee/charge word next to its kind, word-bounded ("coffee",
  "ATM withdrawal", "overdraft protection transfer", "late checkout fee" and a merchant's "club fees" aren't fees); an account
  fee's words must all be fee vocabulary (`ACCOUNT_WORDS`); bare "interest" only for outflows on cards and loans; a positive
  amount only as a reversal (refund, waived, courtesy credit…), which takes its amount off. A home loan's interest
  (`isHomeLoan`: debt kind mortgage/heloc, else the guessed kind) is listed and summed apart, never in the total. Reads:
  `loadFeeItems` in `data/report-pages.ts` (archived accounts left out, as on the other reports; not transfers or excluded rows; a SQL
  prefilter `FEE_SQL_PREFILTER` then `detectFee`). `fee:` tags stay out of Custom's tags (`isKeyTag`). Alerts ride on the
  new-transaction scan (type `fee`, pref `notify_fees`, dedupe `fee:<tx>:<cents>`, not reversals or home loans, a pending row's
  posted twin stays quiet). Books check: the report = every row of the scope read without the prefilter; kinds, months and
  accounts add to the total; All = Family + Personal.
- **Expected refunds:** `expected_refunds` (migration 0020; backup `TABLES` after `transaction_receipts`; "Export my data" as
  `expectedRefund` on its charge): one per charge (unique `transaction_id`), status open / received / cancelled, a settling
  deposit at most once (unique `received_transaction_id`), else `received_cents` + `received_on` by hand. Access follows the
  charge's account (`requireTransactionAccess`; editors change it, another's personal one is "Unknown refund."). Pages:
  "Expect a refund…" in a charge's menu (`refund-dialog.tsx`; outflows, not transfers; amount ≤ the charge, due between
  the charge's day and `MAX_EXPECT_DAYS` after it), `/transactions/refunds` (button on Transactions with the counts, palette; no menu
  item). Suggestions (`refundSuggestions`, `finance/refunds.ts`, pure): the charge's own account only, inflows not
  transfers, from the charge's day to due + `LATE_MATCH_DAYS` (60), at most the expected amount, exact or a related merchant
  key, not settling another; a person confirms (`confirmRefundAction` re-checks). Alerts (type `refund`, pref
  `notify_refunds`) only to the person who marked it, in their daily routine: "may be back" per deposit
  (`refund-back:<id>:<tx>`), "late" per due date (`refund-late:<id>:<date>`). Forecast (`?refunds=1`, switch shown once one
  is open): on its due day into its charge's cash account, a late one today for `FORECAST_LATE_DAYS` (7); never with a
  suggested deposit; low-balance warnings leave them out. Carry (`moveRefunds` in `finance/refund-carry.ts`): when a pending
  charge's posted row was here already, and in a merge fold. Books check: settled once, on the charge's own account, an
  inflow not before it; forecast refunds once, only when asked, nothing else moves.
- **Cards:** `/accounts/cards` (a tab between Accounts and Data coverage). Cards = credit_card accounts of the scope, not
  archived or hidden; cash = checking, savings and cash ones. Limit = the feed's `credit_limit_cents`, else a typed one;
  closing day = the most common day of the last 12 PDF statement closings of the card and its merged feeds
  (`import_batches.details.closing`, else `details.to`, not undone; a month's last day counts as 31; a tie goes to the latest),
  else a typed one. Typed details: `accounts.metadata.card` (`cardDetailsSchema`: `limitCents`, `closingDay`) written with
  `jsonb_set` (`saveCardDetailsAction`, editor access, not merged feeds; both empty removes it), so syncs keep them and
  backups carry them. Use = owed ÷ limit in bps (a credit balance owes 0); totals only over cards with a limit, in the household
  currency. Cash buffer (`cashBuffer`, `finance/cards.ts`): cash − owed, ÷ the last `BUFFER_DAYS` (90) days' spending as
  Reports counts it (all accounts of the scope, transfers out), whole days. Every figure is the card's own, so members
  see the same; the books check compares each shared card across members.
- **Debt planner:** `/planning` (cards and loans in the scope, not archived, hidden or merged away). Terms
  are typed by a person and kept in `accounts.metadata.debt` (`DebtInfo`: kind, `aprMilli`, `paymentCents`,
  escrow for mortgages, intro rate + last month and `paidInFull` for cards), written with `jsonb_set` (syncs
  merge metadata, so they survive); no table, so backups carry them. Rates are integer thousandths of a
  percent (6.875% = 6875; `parseApr`/`formatApr`). Edits (`actions/debt.ts`, also from the account's menu)
  need editor access on the account and refuse merged feeds; fields that don't fit the kind are dropped.
  Math in `finance/debt.ts` (plain, browser + server; the page computes in the browser, state in the
  address: `strategy`, `extra`, `lump`, `mortgages`, `debt`, `debtExtra`): monthly interest =
  `balance × apr / 1,200,000` to the cent, then the payment; payments start next month; a last remainder
  ≤ 1% of the payment folds into the final one; a debt past 10× its start stops, plans stop at 600 months.
  Plans roll over: budget = Σ planned payments + extra (+ one-time in month 1, + the viewer's bonuses in their months unless
  `?bonuses=0`: `PlanLump`s, into the order or straight to one debt, the rest of it into the order), minimums first, then
  avalanche (regular APR desc, never the intro rate) or snowball (balance asc); the baseline is minimums
  only, nothing rolled over. Planned = details present, not paid in full, owed > 0, household currency;
  mortgages only with `?mortgages=1`. Payment hints (`data/debt.ts`) read only the listed accounts' rows.
  Kinds: card, mortgage, heloc (a home equity line: variable rate, planned at today's rate like a card,
  never folded into the mortgage switch), auto, student, personal, other (`defaultDebtKind` guesses from
  the feed's subtype, else the account's displayed name, e.g. "HELOC 1234"; a person confirms it).
- **Goals & sinking funds:** `/planning/goals` (a tab beside Debt payoff, `components/planning/planning-nav.tsx`).
  Tables `goals` + `goal_accounts` (both in backup `TABLES`, in "Export my data" as the goals the person
  sees). A goal tracks `accounts` (Σ balances of linked checking/savings/cash/investment/retirement/
  other-asset accounts; with `count_from`, only what they gained after that day), a `category` (an
  envelope: budgeted − spent since its first budgeted month = Budget's "available"; following one turns
  its budget rollover on; never an income category) or is kept `manual` (`manual_cents`). Progress is
  never stored: `data/goals.ts` works it out per request over the viewer's accessible accounts (13 months
  of month ends; a merged feed reads as its kept account, archived ones drop out, an account counts at its
  earliest known balance before its history starts). Family goals: any member edits, and they follow only
  shared accounts and family categories. Personal goals: only their owner; another member's is answered
  "Unknown goal." Scope is fixed at creation; a link to an account the editor can't see survives their
  edit. Math in `finance/goals.ts` (plain, browser + server): ready by the *start* of the target month, so
  months left = this month up to it and needed = ⌈remaining ÷ months left⌉; pace = average change over the
  last up-to-3 complete months (this month left out); finish = this month + ⌈remaining ÷ per month⌉ (none
  past 100 years); status reached / due / open (no month) / unknown / on_track / behind, the measured pace
  winning over the typed plan. The viewer's own planned bonuses count in their months (`planned`): those before the target month
  come off what's needed, and every finish month includes them. A sinking fund has `repeat_months`: once its month passes the target rolls
  forward. "Mark done" sets `archived_at`; Delete removes it (accounts and categories untouched).
- **Bonuses:** `/planning/bonuses` (a tab after Goals): one-time money a person expects (a bonus, incentive pay, a tax refund) and
  where parts of it go. Table `planned_bonuses` (in backup `TABLES`; "Export my data" has the caller's own): always personal, every
  read and action filters on `owner_user_id` (`ownBonuses`), another's is "Unknown bonus." whatever the role, and they count only
  in their owner's view of Debt payoff and Goals, a family goal's included. `parts` (jsonb): `plan` (the payoff plan's order),
  `debt` (an account) or `goal`, in cents, never more than the bonus. `bonusPlaces` (`data/bonuses.ts`) lists where they may go:
  debts the caller sees and can plan, goals they see that aren't archived; a part whose place is gone shows as not planned.
  Amounts are what the person typed (take-home); nothing is guessed and the cash-flow forecast leaves them out. A yearly one comes
  back every year; a one-time one whose month has passed stops counting. "Mark used" (from the month before) moves a yearly one on
  a year and removes a one-time one, so money already in a balance isn't counted twice. Math in `finance/bonuses.ts` (plain,
  browser + server). "From your paystubs" (`finance/past-bonuses.ts`, pure): the months `payKind` bonuses were paid in during the
  last 24 months, by year, and about what was kept = the bonus × (what its check paid beyond the middle of the nearest usual checks
  of that job, net ÷ gross), unknown when that isn't comparable or falls outside 25-100%.
- **Retirement:** `/planning/retirement` (a tab after Bonuses): a projection from today's balances on a person's own assumptions.
  Table `retirement_plans` (migration 0022; backup `TABLES`; "Export my data" has the caller's own, accounts limited to the
  export's): always personal (`ownRetirementPlans`), another's is "Unknown plan." whatever the role, at most
  `RETIREMENT_PLANS_MAX` (3) per person. `plan` (jsonb, `RetirementPlan`, `planSchema`) holds only what was typed: birth year,
  retire and end ages, account ids, other savings, contributions and spending a year (cents, today's dollars), returns before and
  in retirement with their ups and downs, and inflation (bps), incomes (from an age, inflating or fixed) and events (± at an age, or yearly through one);
  nothing it works out is stored. Accounts (`retirementAccountsOf`): the caller's accessible retirement, investment, savings,
  checking and cash accounts, not hidden, household currency; the start = Σ of the plan's accounts among those + other
  (`startOf`), so an account the person no longer sees counts nothing (the page says so) and saving refuses one. Hints: the birth
  year from `contribution_settings`, last full year's 401(k) + HSA (own and employer) off the caller's stubs, spending = Cash flow's
  average full month of the last 12 × 12 over the "all" scope. Math in `finance/retirement.ts` (plain, browser + server; the page
  computes in the browser): projections are estimates in ordinary decimals. Row k (age = today's age + k − 1): growth at that
  year's return, then contributions (before the retirement age), incomes, events and spending (from it) move at the year's end;
  typed amounts × (1 + inflation)^k except a fixed income; a balance below zero stops at zero and the year is the one it runs out,
  when it lacks at least a cent (`fallsShort`, shared with `simulate`: decimals miss an exact zero by a billionth).
  `project(plan, start, thisYear, returns?)` takes a year-by-year return list. `lastingSpending`
  (whole dollars, doubling then bisecting) and `earliestRetirement` search over `project`. Facts and what-ifs, never advice.
  Chance of success: `simulate(plan, start, thisYear, seed, markets = SIMULATED_MARKETS)` (5,000) runs the same yearly
  schedule as `project` (`schedule` + `yearEnd`, shared) with each year's return lognormal: mean = the typed return,
  standard deviation = `volatilityBps` / `retiredVolatilityBps` (0-`VOLATILITY_MAX_BPS`; zero = the return itself, so
  every market is the projection to the bit). Market m has its own mulberry32 generator (`marketSeed(seed, m)`) and
  calendar year k always takes its k-th Box-Muller draw, so plans run with the same seed meet the same markets. Output:
  the share lasting, the age by which 1 market in 10 falls short (+ how many by then), p10/p25/p50/p75/p90 by year
  (PERCENTILE.INC). Plans saved before the swings read through `withDefaults` (12% / 8%). The page runs it through
  `useDeferredValue(key, "")`: never on the server, never in the way of typing.
  Books check: the accounts offered pass the access rule written in SQL, and each plan's start = plain SQL Σ.
- **Taxes:** `/taxes` (Tax year) and `/taxes/paystubs` (`components/taxes/taxes-nav.tsx`; `?year=`, default
  last year until April 30). 19 US lines in three sections (`TAX_LINES`, `finance/tax.ts`, pure).
  `categories.tax_line` puts a category on a line (family: any member; personal: its owner, else "Unknown
  category."); a transaction's own `tax:<line>` / `tax:none` tag overrides it (`actions/taxes.ts`, editor
  access). `placeTaxRow`: the tag (it also counts a transfer), then an income row's feed type in a taxable
  investment account (a second same-day, same-amount one is the feed's duplicate), then the category's line
  (interest/dividends go by the payee). A category places income only from `TAXABLE_INCOME_CLASSES` and
  payments/deductions only from those and cards (`PAYMENT_CLASSES`): never loans, retirement (reported as
  left out), transfers or excluded rows. Only the viewer's own and family categories place rows (another
  member's personal category has no line in `getCategoryIndex`). Reads in `data/taxes.ts`
  (`listAccessibleAccounts`, archived included; split lines by their own category with the parent's tags);
  CSV `/api/taxes/export` (`finance/tax-csv.ts`, the report CSV rules).
- **Paystubs:** `paystubs` rows belong to the person who added them: every read and action filters on
  `owner_user_id`; another's is "Unknown paystub." whatever the role. Figures only (`PAYSTUB_FIELDS`: 19 lines
  × this period and year to date, cents, grouped Taxes / Before tax / After tax / Other pay) plus
  `deposit_split` (jsonb: last digits + cents for each account the net pay went to; empty = one deposit).
  `source_ref` = `file:<sha256>` (the PDF is read in the browser: `import/paystub.ts`, `import/sha256.ts`,
  plain) or `paperless:<id>`, unique per owner. The reader splits side-by-side boxes (Earnings | Taxes |
  Deductions) by x in a PDF and by the order of parts in Paperless's OCR text (spaces collapsed, no
  positions); a lone amount is year to date (gross and net: this period) unless flipping it makes gross −
  deductions = net. A direct-deposit advice prints its net pay as $0.00: the net is then the deposits under it
  ("CHECKING $1,000.00"; a masked account number when printed), else the check's "*****2,345.67", and its pay date the check's lone "Date:". A
  deduction with an unknown name counts only when the stub adds up with it. Reimbursements (`untaxed`) may be
  in gross or paid on top of it: both add up (`unaccountedCents`), and `grossCountsUntaxed` tells which. The same
  period + gross + year-to-date gross with another pay date or net (`sameStubReadAgain`) is the same stub read wrong
  before: adding its PDF opens the saved one as a correction. Paperless's own date (the first on the page, often the period's
  start) is a pay date only once the period is over. A copy = same pay date + net (+ gross when both have one) whatever the employer's name
  (`samePaystub`): refused on save, skipped and counted when adding PDFs or checking Paperless, flagged on
  saved rows; an employer name already in use is kept (`knownEmployerName`). Deposit matches, year-to-date
  gaps, the 401(k) against `PAYROLL_LIMITS` (deferral, catch-ups, SS wage base, HSA per year: update yearly) and
  the expected W-2 (SS wages capped, health/dental/vision/other pre-tax as section 125; untaxed pay that gross
  counts is out of box 1, and out of boxes 3/5 only when the Medicare withheld fits that; paid on top of gross
  it comes off nothing) are worked out per
  request (`finance/paystubs.ts`, pure). The 401(k) limit is one per person: with their catch-up, against every employer's stubs of the year (`retirementStatus`'s `person`). Every figure of a year goes through `yearTotal`, line by line (its newest year to date + what came after it: a stub
  may print one for some lines only), over stubs in `inPayOrder`: same-day checks of an employer in the order their year to date carries on, never by when
  they were added. Deposits: each split part its own exact deposit (the account whose mask or
  name digits match, never one showing other digits; a transfer row only into the named account; named parts first, `pairUp`), else the
  exact net within −3..+5 days of the pay date, else two deposits in different accounts; linked transfers
  and excluded rows never (a pay date before the bank history here says so instead of "no deposit found").
  Paystubs never go to the AI. `byEmployer` joins two names of one job when the year to date carries on from one to the next (a
  renamed employer), so no year counts twice.
  **Paperless-ngx** (`paperless/client.ts`, server-only): one link per person (`paperless_links`, because a
  token reads everything its Paperless user can). The server asks from inside the home network, so an owner or admin decides which
  Paperless servers (`households.paperless_addresses`, migration 0038): their own link adds its server, a member links and checks only listed
  ones (`mayUsePaperless` in `paperless/address.ts`; Settings → Household → Paperless). Token AES-GCM with AAD `paperless-token:<userId>`, in backup
  `SECRETS`, never sent back. Saving checks that the tag exists; a new address needs the token again. Only
  GETs to `/api/tags/`, `/api/documents/` (tagged, text and metadata, at most 250 per check; one by
  `id__in` for "Read again from Paperless") and `/api/correspondents/<id>/`, with `Authorization: Token`,
  redirects refused, a 15 s timeout, zod-checked answers, errors by kind (never Paperless's own text). A
  check returns at most 20 new documents parsed into drafts (the OCR text never reaches the browser);
  nothing is stored until the person saves each.
- **Pay history:** `/taxes/pay-history` (a tab after Paystubs), the caller's own stubs only. `paystubs.earnings` (jsonb,
  `PaystubEarning[]`: label, hours and rate as decimal strings, cents, year to date, `untaxed`) keeps the earnings box's lines,
  which the reader gives only when they come to the gross pay (`earningsAddUp`; imputed income, employer HSA money and
  reimbursements may be in it or beside it); a save drops them when the gross saved no longer fits. Null = typed in, or saved
  before they were kept: adding the PDF again fills them in without a review (`addEarningsAction`; several files at once, or a
  Paperless stub's PDF). Math in `finance/pay-history.ts` (pure): `payKind` by the line's name (regular, time off included /
  extra / bonus / other / notPay), a year's figure = the last year to date + what came after it, pay (`earned`) = gross −
  imputed − employer HSA − untaxed pay that gross counts, take-home = earned − every deduction. Change: whole years, or a year
  so far against stubs paid by the same day last year (+3 days); a first year without its January compares with nothing.
  Raises (`rateRuns`): hourly from the regular line's rate, else the regular pay a check; one check between two rates is the
  raise's first, one odd check is set aside, a salaried check counts when it repeats. Facts only: nothing is projected.
- **401(k) & HSA pace:** `/taxes/contributions` (a tab after Pay history; `?year=` next year), the caller's own stubs only. What's in
  off the stubs, what a usual check puts in, the checks to come (this year and next), when the limit is reached, and the percent or
  amount that reaches it on the last check. `finance/contribution-plan.ts` (pure, server) reads the stubs; `finance/contributions.ts`
  (plain) does the pace math in the browser (the "Try" box and the extra-pay switch make no round trip). The checks to come are
  `regularPay` + `paydaysAhead` in `finance/paychecks.ts`, shared with the forecast; with several jobs, the better paid one's, while
  every job's money counts toward the limit. A percent is taken on gross − imputed − employer HSA − untaxed (`eligiblePay`); it's a
  percent when checks of different pay share the rate, an amount when they share the dollars, else a percent only near a half point.
  Checks at the limit never set it. Extra pay (checks over 5% above usual in the last year whose 401(k) took its share) lands on the
  same check a year on and is a switch. HSA = own + employer's (last year's employer money is expected again until it's in). A payday
  that a holiday moves into December counts there, and the page says what changes if payroll dates it in January. Limits are
  `PAYROLL_LIMITS` (`yearLimits`: catch-up by age at the year's end, or assumed when stubs pass the plain limit; a year not announced
  borrows the latest and says so). Birth year and HSA coverage are optional, per person (`contribution_settings`, in backup `TABLES`
  and "Export my data"); without coverage the page asks and claims no HSA limit. Facts and what-ifs only, never advice.
- **Line endings:** LF everywhere — the image is built on Linux from what git holds
  (`.gitattributes` commits text as LF; a CRLF saved here still changes `tree-hash.sh`). Windows `python` text-mode writes turn files
  CRLF; edit with node or the editor tools.
- **Dev gotcha:** after a schema change, restart `npm run dev` — the cached db singleton keeps the old
  schema for relational queries. A service worker left by a production build on the same origin
  (`localhost:3000`) serves cached `/_next/static` chunks to `npm run dev` (hydration errors, new pages
  missing their CSS): unregister it and clear its caches in that browser.
- **Build gotcha:** `next build` failing with `EPERM … unlink …\.next\…` on Windows is a sync program (a project
  inside a cloud-synced folder) that turned a build folder into one Next can't clear: delete `.next` (generated, not in git) and build again.

## 3. Money rules (non-negotiable)

- All money is **integer minor units** (cents). DB type `bigint` (Drizzle `mode: "number"`; values are
  asserted to be safe integers in `src/lib/money.ts`). Never use floats for money; never `parseFloat`.
- Quantities and per-unit prices are `numeric(18,6)` and travel through the app as **decimal strings**.
- `src/lib/money.ts` is the only place that parses/formats money: `parseMoneyToCents`, `decimalToCents`,
  `formatCents`, `sumCents`, `percentBps`, `applyBps`, `allocateCents` (largest-remainder, never loses a cent),
  `parseCsvAmountToCents` (bank-export formats: trailing minus, CR/DR, parentheses, decimal comma). `parseMoneyToCents` (typed amounts) takes "12,50" where it can
  only mean that and refuses more than two decimals; a box says when it can't read what was typed.
- **Sign convention (stored values):**
  - `transactions.amount_cents`: negative = money leaving the account (spend, outflow, card purchase);
    positive = money entering (income, refund, card payment received).
  - `accounts.current_balance_cents`: contribution to net worth. Assets positive, liabilities
    (credit cards, loans, mortgages) **negative**. Net worth = plain sum.
  - Adapters convert provider polarity to this convention. `accounts.invert_sign = true` flips provider
    values for that account (applied in the sync engine, never in adapters).
- A balance a person types goes through `typedToBalance` (`finance/typed-balance.ts`, plain) and back into the box through
  `balanceToTyped`: a debt's box shows what's owed (stored negative; a typed minus is a credit balance), any other keeps its
  own sign (a minus on checking is an overdraft). Never `Math.abs` one. `components/accounts/balance-input.tsx` is the box:
  a ± button, because a phone's number keypad may have no minus, and what a minus means in words.
- A manual account whose type changes between owned and owed turns its balance and recorded days with it when they have the
  wrong sign for the new side (`sideChangeTurnsSign`, `flipBalances` in `finance/polarity.ts`), and the balances its imports keep in
  `details` (a statement's opening and closing, a balance file's `writtenValues` and `replaced`); its transactions stay. Refused
  with holdings or locked statements. A synced account's sign is its feed's: `invert_sign`, which flips the same plus the transactions.
- Totals for Income / Spending / Budget **exclude** `is_transfer = true` and `is_excluded = true` rows.
- `merchant_key` (from `normalizeMerchant` in `src/lib/finance/merchant.ts`) is stored on transactions and
  keys `merchant_memory`. Letters of every alphabet stay in the shown name, a key drops their accents. Changing the normalizer changes keys for new rows only:
  ship a backfill with it, like `finance/merchant-backfill.ts` (what versions that kept only A-Z stored: run by `scripts/migrate.ts` at every start and at the end of a
  restore; it changes only rows still holding exactly the old reading, with what was learned, tracked or saved under it).
  A key that names no merchant (`isGenericMerchantKey`: "check", "deposit", "withdrawal", "unknown") is never learned and never
  applied; an older memory entry under one shows as "Not used". Rules are for those.
- Split transactions: parent keeps the full amount; `transaction_splits` children must sum to the parent
  exactly (enforced in `src/lib/finance/splits.ts` inside a DB transaction). Reports use children when
  `is_split = true`. A split follows its charge in the sync engine (`applySplitParts`): a pending row's split
  stays on it when it posts, and when a feed changes the amount the parts keep their
  proportions (`followAmount`, largest remainder) and the row is flagged for review; a zero or sign-flipped
  amount unsplits it into the largest part's category, also flagged. A posted row that was already here keeps
  a split or category a person gave it.

## 4. Authentication & authorization (defense in depth)

1. `src/proxy.ts` — optimistic: no session cookie (and no trusted-proxy header) → redirect to `/login`.
   It never grants access.
2. `src/lib/auth/dal.ts` — **the** authority. Every Server Component page, Server Action and Route Handler
   that touches user data calls `requireSession()` (or `getSession()` for optional auth) first.
   Never accept a `userId`/`householdId` from the client; derive them from the session.
3. Sessions: random 32-byte token in `dm_session` cookie (HttpOnly, SameSite=Lax, Secure per
   `COOKIE_SECURE=auto|true|false`); DB stores only `sha256(token)`. A fixed `SESSION_TTL_DAYS` (30) from sign-in,
   the same deadline in the cookie and the DB; activity updates only `last_active_at`.
   2FA users first get an `mfa_pending` session (10 min) that the DAL treats as unauthenticated except
   for `/login/2fa`.
4. Passwords: `crypto.scrypt` (N=2^15, r=8, p=1, 64-byte key, 16-byte salt), `timingSafeEqual`.
   Complexity: ≥12 chars and ≥3 of {lower, upper, digit, symbol}.
   A forgotten one is replaced only from the server's terminal (`scripts/reset-password.ts`, `setForgottenPassword` in `auth/password-reset.ts`):
   never from an action or route, whatever the role. It ends the person's sessions and AI tokens, forgets the wrong tries that lock them out, keeps
   2FA unless told it is lost, and sends them a `security` notice.
5. Brute force: `login_attempts` rows per email+IP; progressive delay; 5 consecutive failures in 15 min
   → 15-minute lockout (per email and per IP). Every try is reserved before it is checked (`reserveLoginAttempt` in
   `auth/rate-limit.ts`: advisory locks on the key, then the address, then a `pending` failure row) and settled after
   (`settleLoginAttempt`), so parallel tries can't slip past the limit; one that never settles stays a failure.
   Sign-in, 2FA, passkey sign-in and `confirmPasswordAndCode` all use it.
   The address is the last `X-Forwarded-For` entry (`clientAddress` in `http/client-address.ts`), which a visitor without a proxy can
   make up, so 30 failures in 15 minutes over one *peer* (the socket's address, `login_attempts.peer_address`) lock that peer too.
   Somebody who signed in all the way from their address in the last 30 days is let past that one (`signedInHere`), so strangers can't lock out a
   household behind one proxy; the email's own five tries still count.
   Next only fills `X-Forwarded-For` in when it is missing: `notePeerAddresses` (`http/peer-address.ts`, from `instrumentation.ts`) notes the
   socket's address under a header name made up at each start (a request Next sends on to itself comes from this machine and keeps the visitor's). Never key a limit by a forwarded address alone.
6. TOTP (RFC 6238, SHA-1, 30 s, 6 digits, ±1 step, replay-protected via `users.totp_last_step`),
   secret AES-GCM encrypted; 10 single-use recovery codes stored as SHA-256 hashes. A code is spent by one
   conditional update (`auth/second-factor.ts`: `spendTotpStep` only moves the step forward, `spendRecoveryCode`
   rewrites the list only if it is still as read), so the same code sent twice at once passes once.
   Setup asks for the password first; the new secret stays in process memory (`TotpSetups`, `auth/totp-setup.ts`: that session only,
   15 minutes, 10 wrong codes) and is stored once a code confirms it.
   When the server's key no longer opens the secret, recovery codes still sign in and confirm (`spendAuthenticatorCode` says `unreadable`, shown as
   `TOTP_UNREADABLE`): never decrypt before trying them.
   Turning 2FA on or off signs out the person's other sessions; a password change asks for a code too when 2FA is on.
   "Sign out other devices" leaves AI tokens (made only with password + code; a password change revokes them).
7. Trusted reverse-proxy SSO: honored only when `TRUSTED_PROXY_SECRET` is set **and** the owner (only the owner) enabled
   it in Settings **and** the request carries `x-wyvern-proxy-secret` matching (timing-safe). Header
   `TRUSTED_PROXY_HEADER` (default `Remote-Email`) must match an existing active user. No auto-provisioning.
   The header must be a plain name that says who the person is (`identityHeaderProblem` in `auth/proxy-header.ts`,
   plain: never the secret header, `authorization`, cookies, `host`/`origin`/`referer`, `forwarded`,
   `x-forwarded-for/host/proto/port/prefix` or `x-real-ip`; `x-forwarded-email`/`-user` are fine); Settings won't
   switch it on otherwise, and only with the owner's password (and code); switching it off takes neither. A comma-joined value signs nobody in (`proxyIdentityEmail`).
8. Passkeys (WebAuthn, `@simplewebauthn/server` + `/browser`, the only auth libraries): table `passkeys` (migration
   0026; public key as COSE base64url, counter, transports, `rp_id`, name, synced flag; in backup `TABLES`, "Export my
   data" lists names, addresses and dates only). The relying party comes from the request (`relyingParty` in
   `auth/passkey-rules.ts`, plain): Origin's host must equal `x-forwarded-host || host` (as `isSameOrigin`), https
   for any host name, http only for `localhost`, never an IP address; a passkey works only on the host it was made on
   (`rp_id`). Discoverable, `userVerification: required`, attestation none (`auth/passkeys.ts`, no DB). A passkey
   sign-in is both factors: it skips TOTP and creates a full session, else it follows `loginAction` (active users,
   rate limit key `passkey:<email>` or `passkey:unknown` + IP, `lastLoginAt`, a safe `next` by `redirect`). The
   userHandle (the user id's 16 bytes) must match the stored owner; a counter that goes backwards is refused.
   Challenges live in process memory (`auth/passkey-challenges.ts`: `ChallengeStore`, 5 minutes, single use, 500 at
   most), named by the `dm_webauthn` cookie (HttpOnly, SameSite=Strict); an add's challenge is bound to the user and
   session. Adding needs the password and, with 2FA on, a current code (`confirmPasswordAndCode` in `auth/reauth.ts`,
   server-only: wrong tries count toward the lockout under `reauth:<email>`; also used by the 2FA actions and the
   password change). At most 10 per person, names up to 60 characters. Each person reads, renames and removes only their
   own, whatever the role ("Unknown passkey."). Adding and removing send the person a `security` notice. `next.config.ts`
   sets `logging.serverFunctions: false`, so `next dev` doesn't print actions' arguments (typed passwords).
9. Read-only AI access (MCP): `POST /api/mcp` (`src/app/api/mcp/route.ts`, outside the proxy matcher), Streamable HTTP,
   stateless, JSON answers only (GET/DELETE 405). Only `Authorization: Bearer dm_…` signs in: cookies are never read, and
   a foreign `Origin` is 403. Tokens: `ai_access_tokens` (migration 0027; SHA-256 of 32 random bytes + a hint; 30/90/365
   days; at most 5 per person; not in backups, so a restore revokes them; "Export my data" lists names and dates), made
   with `confirmPasswordAndCode` (`actions/ai-access.ts`, a `security` notice on make and revoke), seen and revoked only by
   their person. Deleted on a password change, an admin's sign-out-everywhere and deactivation (`deleteUserAiTokens`);
   an inactive person's token is refused. `authenticateAiToken` (`mcp/auth.ts`, server-only) gives the person's
   AuthContext with `via: "token"` and, unless the token includes personal accounts, `sharedOnly`, which
   `accessConditions` turns into shared accounts only for every read (tools also map the scope to `family`). Limits in
   process memory: 120 requests a minute per token, 10 wrong tokens a minute per address (counted only for wrong ones, so
   a right token always gets in). Protocol (`mcp/protocol.ts`, plain: `initialize`, `ping`, `tools/list`, `tools/call`,
   batches; versions 2024-11-05 to 2025-11-25) and nine read-only tools (`mcp/tools.ts`) over the pages' own reads plus
   `searchTransactionsForAi` (`data/ai-access.ts`); money as decimal strings; only the person's own and family categories
   are searchable by name. A new tool must only read, through `src/lib/data/*`, and joins the books check's privacy test.

### Household roles
`owner` (one, created by `/setup`) > `admin` > `member`. Roles govern household administration
(provider configs, members, trusted proxy). **Roles never grant access to another user's personal
accounts** — not even `owner`.

### Account access model (`account_members`)
- Every account has exactly one `access_level = 'owner'` member (the user who linked/created it).
- `accounts.visibility`:
  - `personal` → only the owner member can see it. Other member rows are dormant (kept so re-sharing
    restores prior levels).
  - `shared` → every household member has a row: `editor` (categorize, split, tag, sync) or `viewer`
    (read only). `ensureSharedMembership()` backfills missing rows (default `editor`).
- Effective access (SQL, implemented once in `access.ts → accessConditions`):
  `member row for (account, me) AND (access_level = 'owner' OR visibility = 'shared') AND NOT archived-filter
  AND merged_into_id IS NULL` (merged sources only with `includeMerged`, e.g. `requireAccountAccess`).
- Merging requires the owner of every account involved; the kept account's visibility then governs all of
  the group's transactions. Merged sources are shown only to their owner.
- Global Scope Switcher (`dm_scope` cookie): `all` = effective access; `family` = effective ∩ `shared`;
  `personal` = accounts I own with `visibility = personal`.
- Mutating anything tied to an account calls `requireAccountAccess(accountId, minLevel)` or
  `requireTransactionAccess(txId, minLevel)` (`viewer < editor < owner`).
- Only the account owner may change visibility, member levels, `invert_sign`, archive, delete.
- A connection can hold the linker's personal **and** shared accounts. For a connection someone else
  owns, show only counts of accounts you can see, and never their free-text provider warnings
  (`getAccountsPageData`). Of its syncs they hear that, when and whether it worked: no counts of accounts or transactions, no duration, no
  provider words (`providers/sync-view.ts`, plain, written out field by field; a new field stays private). Plaid's duplicate check and live
  Item count use only `knownPlaidLinks` (own links and those behind a visible account).
- Categories/rules/merchant memory with `scope = 'personal'` are visible only to `owner_user_id`.
  If another user's personal category is attached to a shared transaction, the UI shows it masked
  as "<Name>'s personal"; a page sends that label only for one on something it shows (`labelsFor`), or the list would tell how many there are.
- Learning stays private: `memoryOwnerFor(userId, categoryScope, accountVisibility)` — a correction on a
  personal account or to a personal category becomes the editor's *personal* merchant memory; only shared
  account + family category becomes family memory. Family rules may set only family categories. On a shared account personal memory
  applies only what its members can already see there: the category when a shared account of its owner has the merchant in it, the
  name when one of those rows carries it (`shownOnShared` in `finance/categorize.ts`). One change at a time per household writes it (`learnInTurn`).
- Where a rule runs: `ruleReaches` (`finance/rules.ts`, plain; the categorizer, the Rules page, previews and "Run on existing" all use it): a personal
  rule its owner's accounts, a family rule the shared ones and its author's private ones, never another member's. Author =
  `rules.written_by_user_id` (migration 0035; null = its maker): whoever last changed its scope, conditions, actions or "Stop here", switched it on again or moved
  it. A family rule may only name shared accounts; one that names an account gone private since is shown through `ruleAsSeen`
  (`data/rules.ts`: ids the viewer can't see left out, a rule on such accounts alone left out whole, only its maker or author told there
  is more), and a save keeps what the editor can't see. Every new reader of `rules` goes through it. Turning a
  personal rule into a family one needs editor access to a shared account, like making one. When a rule last ran is never shown (it
  can be on a private account): the page gives the viewer's own matches and the newest of them.
- A merged feed is never open to more people than the account it is hidden behind: `closeMergedFeeds` (`finance/sharing.ts`: personal with
  it, no member row the kept account lacks, viewer where that says viewer) on merge, on promote, before a feed is taken out and whenever the
  kept account's sharing or a member's level changes; `promoteSource` gives the new account exactly the old one's member rows.
- Recurring schedules: `anchor_date` gives the day (the 31st, cut in short months; a found one's by `monthlyAnchor`, so February 28 after January 30 means the 30th), `starts_on` (migration 0034, null = from the
  anchor; a found one also before it) the day it counts from. Read them only through `seriesOccurrences` / `seriesStart`
  (`finance/recurring.ts`). A save goes through `editedSchedule`: a due date left as shown never becomes the schedule's day; a new
  amount, payee or account counts from the next due date, so a payment at the old price isn't asked for again.
- Every two weeks or twice a month: `twoWeeksOrTwiceAMonth` (`finance/cadence.ts`, plain) is the one place that tells them apart, for detection, the
  forecast, the 401(k) pace and checks a year: by how many days the dates stray from each schedule once weekends and bank holidays
  (`finance/business-days.ts`) are allowed for, in one direction per schedule; a tie is two weeks unless the usual days (1 & 15, 15 & last) fit.
  `twiceAMonth(day)` gives the two days an anchor means: 1 → 1 & 15, 16 → 1 & 16, 31 → 16 & 31, any other and the one 15 days on. Another
  member's personal item hides a suggestion from nobody and says nothing.
- Recurring items: the scope is fixed when one is made (an update keeps it), a family item takes neither a personal account
  nor a personal category, and tracking a suggestion needs editor access on its account (`recurringScope`,
  `recurringCategoryProblem` in `finance/visibility-rules.ts`). A shared-only AI token reads no personal category names, its
  person's own included (`categoryNameVisible`, used by `getCategoryIndex`).
- Invites (`claimInvite` in `auth/members.ts`): a link is as good as who made it (`inviteIsOpen`: still an active owner or admin; `revokeInvitesOf` when they stop being
  one). The invite row is locked and checked (address, existing user) before it is
  claimed, so a mistyped address leaves it usable and a second submit finds it used. Forms anyone may send (`/setup`, `/invite`) check that they can
  lead somewhere before they hash a password (`inviteProblem`), then again in the transaction. A link made now opens the address in use
  (`linkOrigin` in `http/origin.ts`): anything in the headers but a plain host over http or https gives `APP_URL`. Sign-in's `next` is a path of this app
  without control characters, judged as a browser resolves it (`isSafeRedirect`).
- AI categorizer (OpenAI-compatible, key AES-GCM encrypted; a new endpoint address needs the key typed again,
  `keyMustBeTypedAgain` in `ai/endpoint-key.ts`, so the saved key can't be pointed elsewhere): the automatic post-sync run covers **shared
  accounts only**; personal accounts are sent only when their owner presses "Categorize unreviewed". Only
  description (runs of four digits or more as `#`: `forAi`), direction, amount and category names leave the server; the AI sets the category only and
  results stay `needs_review` until approved. The AI transfer review (`src/lib/ai/transfers.ts`, and the
  categorizer's `"transfer": true` flag) follows the same account rule ("Check with AI" adds the presser's
  own editable accounts) and sends direction, amount, account *type*, description and the days between a
  pair's sides, never account names or numbers; its verdicts are hints in `transfer_reviews`, and nothing
  is linked until a person clicks. After a sync `reviewWithAiAfterSync` does both for the rows added since it started, one run per
  household at a time; another connection's rows that arrive meanwhile get their turn right after (`ai/run-again.ts`).
- Household backup/restore is **owner only** and needs the owner's password (restore also a typed
  confirmation). The file holds every member's data, personal accounts included, protected only by the
  passphrase: the one deliberate exception to "roles never grant access". Members are notified of every
  backup and restore.

## 5. Provider architecture (strict isolation)

```
src/lib/providers/
  types.ts         ProviderAdapter interface + Normalized* types (the ONLY contract)
  registry.ts      providerId → adapter map, metadata for UI cards
  config.ts        resolve provider config: env vars first, else provider_configs (AES-GCM)
  sync-engine.ts   decrypt → adapter.syncConnection → upsert → snapshots → transfers → categorize → sync_logs
  sync-schedule.ts which connections a scheduled sync tries (plain)
  sync-view.ts     what the owner and other members hear of a sync (plain)
  pending.ts       what became of pending charges a feed stopped listing
  key-holder.ts    whose own account the household's keys open (SnapTrade's personal API keys)
  snapshots.ts     daily account & holding snapshot upserts
  plaid/ snaptrade/ simplefin/ manual/ demo/   one adapter each, nothing shared between them
  teller/          retired stub (see below)
```
- Provider SDK imports (`plaid`, `snaptrade-typescript-sdk`) are allowed **only**
  inside their provider directory. UI, budgets, rules, notifications read normalized tables only.
- Secrets: provider configs in `provider_configs.encrypted_config`, per-connection tokens in
  `connections.encrypted_credentials`, both AES-256-GCM with `APP_ENCRYPTION_KEY`
  (`src/lib/crypto.ts`, format `v1:<iv>:<tag>:<ciphertext>` base64url). Decrypted values never leave
  the server; UI receives only `hasSecret` booleans / masked hints.
- Keys that open one person's own accounts (`ProviderAdapter.opensHoldersAccounts`: SnapTrade without a registered user) work only for their holder:
  `requireKeyHolder` before a connection is made, before a portal link and at every sync. The holder is chosen when the key itself is typed
  (`provider_configs.key_holder_user_id`, migration 0035) and only changes with it; for a key saved before, `pickKeyHolder` (who saved it if they
  use it, else who connected first; keys from env: the household's owner).
- A security a feed lists twice in one account is one holding, added up (`combineHoldings`; never two currencies).
- Upserts are idempotent on `(connection_id, external_id)` for accounts and `(account_id, external_id)`
  for transactions; provider payloads kept in `raw_payload` jsonb. Provider refreshes never overwrite
  user-edited fields (payee, category, notes, tags, flags).
- Provider guardrails: Plaid cursor `/transactions/sync` + duplicate-institution check + Production
  confirmation (10-item Trial cap); SimpleFIN 24 requests/day counter, 90-day max window, 7-day overlap,
  `pending=1` only when enabled, `errors`/`errlist` surfaced as warnings. Only `simplefin.org` and its subdomains over https are contacted
  (`isSimplefinUrl`): the setup token's address, the access address it gives, and the saved one at every sync. Its answer is read piece by piece, never validated as a
  whole: a transaction whose amount or date can't be read is left out and keeps the account's `balanceDate` where it was, so later
  syncs ask for it again; an account without a readable balance is left alone, rows included (they belong with the new balance); a
  holdings list with one that can't be read isn't authoritative, so the stored holdings stay. Each is a warning naming the account;
  only an answer in which no account can be read fails the sync.
  A setup token works once: `ClaimedTokens` (`providers/claimed-tokens.ts`, plain) keeps its answer per person, in process memory for 30
  minutes, until the connection is saved.
  A connection's last success says nothing about one account's: a broken bank link goes on answering with old data while the
  others sync. How far each account's transactions are complete is in its `metadata` (`KnownAccount.metadata`): SimpleFIN's
  `balanceDate` (when it moves on from before the window, or an account is new to the connection, a second request goes back
  to it, at most 88 days: `accountsBehind`; kept as it was when that request can't be made) and SnapTrade's
  `transactionsThrough` (each account's own window, a year for a new one; it stands still while its transactions fail or its
  brokerage is disconnected).
  Pending charges: a feed that lists everything pending anew says for which accounts (`SyncResult.pendingListedFor`; SimpleFIN, whose window
  reaches back to the oldest one stored), and `settlePending` (`providers/pending.ts`) gives a stored one that is gone to its posted row
  (`matchPending` in `finance/feed-match.ts`: the same amount within 10 days, else the merchant's only one, the likeliest by `PendingHints`: rows that can't be it, were here before this
  sync, or that another feed has already) or removes it; one a person worked on
  waits those 10 days first. A balance a feed doesn't give is `null`, never 0: the stored one stays, and one never known is recorded nowhere.
  A Plaid card or loan balance is `-current` (`plaid/balance.ts`): negative means the lender owes the holder, and
  `available` there is credit left, never a balance.
  Teller shut down its API in July 2026 (api.teller.io and the Connect script stopped answering): it is
  not offered for new connections and has no settings; `teller/` is a stub whose syncs fail with a
  message to re-link through SimpleFIN or Plaid. The enum value stays, so old backups still restore.
  SnapTrade uses only its current endpoints (`/accounts/all`, `/authorizations`, `positions/all` +
  `balances`, `transactions`): the old `/accounts`, `/holdings` and `/activities` return 410 Gone for
  newer SnapTrade customers. Check the SDK's `@deprecated` notes before using another SnapTrade call.
  A SnapTrade investment account's balance is the sum of this sync's holdings, cash included, when they
  cover the account (`snaptrade/balance.ts`: no futures/CFDs left out, one currency, within 25% of
  `net_value`), timed by the positions' `as_of`; otherwise `net_value`, which SnapTrade refreshes only
  about daily (a day behind the positions, which performance would read as money moving).
  `syncSnaptradeWith(api, …)` runs the sync against a stub in `index.test.ts`.
- Syncs for one connection are serialized in-process (single app container by design).

## 6. Database schema map (`src/lib/db/schema/`)

| File | Tables |
| --- | --- |
| `enums.ts` | all `pgEnum`s |
| `auth.ts` | `households` (incl. transfer-matching settings, allowed Paperless servers), `users` (incl. `overview_layout`), `sessions`, `login_attempts`, `passkeys` (a person's passkeys: public keys only), `ai_access_tokens` (a person's read-only AI tokens: hashes only), `invite_tokens`, `system_settings` |
| `providers.ts` | `provider_configs`, `connections`, `sync_logs`, `valuation_settings` (RentCast key + monthly cap) |
| `accounts.ts` | `accounts` (incl. `count_in_cash_flow`), `account_members`, `account_balance_snapshots` |
| `transactions.ts` | `transactions` (incl. `version`), `transaction_splits`, `transaction_aliases` (merged feeds' ids, what each feed said of the row, and the import it came from), `transfer_reviews` (transfer verdicts), `transaction_receipts` (receipt files' rows), `expected_refunds` (a charge's expected refund and what settled it), `reconciliations` (locked statements), `transaction_changes` (change history) |
| `budget.ts` | `category_groups`, `categories` (incl. `tax_line`), `budget_allocations`, `recurring_series` (incl. `starts_on`, `reviewed_at`: "Keep it") |
| `goals.ts` | `goals`, `goal_accounts` (accounts a goal follows) |
| `collections.ts` | `collection_items` (a collection's items: cost, typed and market worths, sale, purchase/sale links, price link, each person's alert, grader and cert), `collection_settings` (the household's PSA key and the day's lookup count), `collection_photos` (item photos' rows; the files sit beside receipts), `collection_costs` (other and selling cost lines), `collection_receipts` (their receipts' rows, per collection), `collectible_prices` (daily card and metal prices; global, not in backups) |
| `bonuses.ts` | `planned_bonuses` (one person's expected bonuses and where they go) |
| `retirement.ts` | `retirement_plans` (one person's retirement assumptions, at most three) |
| `reports.ts` | `saved_reports` (custom reports, family or personal; a target makes a watchlist) |
| `taxes.ts` | `paystubs` (one person's figures), `contribution_settings` (their birth year and HSA coverage), `paperless_links` (a person's Paperless-ngx link) |
| `email.ts` | `email_links` (a person's alerts mailbox + read cursor), `email_cards` (bank + last four → account), `email_messages` (one per email read: outcome, details, transaction) |
| `investments.ts` | `holdings` (incl. `expense_ratio_ppm`: a typed fund cost), `holding_snapshots`, `security_prices`, `security_price_history` (daily closes), `security_dividends` (dividends by ex-date; both global, not in backups), `investment_targets` (the family's and each person's target mix) |
| `learning.ts` | `rules`, `merchant_memory`, `ai_settings` (incl. `identify_cards`), `import_profiles`, `import_batches` |
| `notifications.ts` | `notifications`, `notification_preferences`, `push_subscriptions` |

`system_settings` holds instance-wide state (VAPID keys, cron status, notify watermarks) plus each
household's nightly-backup schedule (it belongs to this server's backup folder), and is not part of
household backups.

Key constraints: `accounts (connection_id, external_id)` unique; `transactions (account_id, external_id)`
unique; `account_balance_snapshots (account_id, snapshot_date)` PK; `holding_snapshots (account_id,
security_key, snapshot_date)` PK; `budget_allocations (category_id, month)` unique;
`merchant_memory (household_id, owner_user_id, merchant_key)` unique NULLS NOT DISTINCT.

Deliberate deviation from the original brief: `holding_snapshots` stores `price` as `numeric(18,6)` (not
`price_cents`) so sub-cent prices (crypto, penny stocks) stay exact; `market_value_cents` is the money figure.

## 7. Directory layout

```
src/app/(auth)/        /login, /login/2fa, /setup, /invite/[token] (no shell)
src/app/(app)/         authenticated shell: overview, accounts (+ /accounts/cards, /accounts/statements (+ /reconcile), /accounts/coverage), transactions (+ /transactions/review, /transactions/refunds), budget (+ /budget/categories, /budget/year), investments (+ /investments/collections),
                       reports (+ /reports/categories, /reports/year-over-year, /reports/merchants, /reports/fees, /reports/flow, /reports/custom),
                       recurring (+ /recurring/subscriptions, /recurring/forecast), planning (+ /planning/goals, /planning/bonuses, /planning/retirement), taxes (+ /taxes/paystubs, /taxes/pay-history, /taxes/contributions), rules (+ /rules/memory, /rules/ai, /rules/transfers), import (+ /import/email), settings (account,
                       notifications, household, data, system)
src/app/api/health     liveness/readiness for Docker
src/app/api/push/resubscribe   service-worker endpoint for rotated push subscriptions
src/app/api/backup/{export,restore}   owner-only encrypted household backup (restore is excluded from
                       the proxy matcher so large uploads aren't buffered); /api/backup/files/[name] downloads
                       a nightly backup (owner); /api/export/me = "Export my data"; /api/reports/export = report CSVs;
                       /api/taxes/export = the tax year's CSV (or its Collectibles sold); /api/budget/export = the budget month's or year's CSV
src/app/api/receipts   POST attaches a receipt, [id] serves one (excluded from the proxy matcher)
src/app/api/collection-photos   POST adds a collection item's photo, [id] serves one (excluded from the proxy matcher)
src/app/api/collection-receipts   POST attaches a receipt to a cost line, [id] serves one (excluded from the proxy matcher)
src/app/api/card-images   GET passes a catalog card's picture through (TCGdex, Scryfall), for anyone signed in
src/app/api/mcp        read-only AI access (MCP) for a bearer token (excluded from the proxy matcher)
src/app/manifest.ts    PWA manifest;  public/sw.js service worker;  public/offline.html;  public/icons/ +
                       src/app/favicon.ico: all generated from scripts/icon-source.png by
                       `node scripts/make-icons.mjs` (bump `VERSION` in sw.js when they change)
src/instrumentation-client.ts   runs first in the browser: Zod without code built from text (the pages' policy refuses it)
src/instrumentation.ts starts src/lib/cron/scheduler.ts (sync, snapshots, quotes, home values, housekeeping, …) on the Node runtime
src/components/ui/     shadcn primitives
src/components/shell/  sidebar, top bar, scope switcher, month picker, search, mobile nav, theme, user menu
src/components/<feature>/  accounts, transactions, settings, auth, brand, common, overview, budget,
                       recurring, investments, collections, rules, import, transfers, reports, planning, taxes (the notification drawer is
                       shell/notification-bell.tsx)
src/components/charts/ chart-kit.tsx (client: axes, tooltip, legend), palette.ts (plain: categorical hues),
                       sparkline.tsx (tiny SVG trend line for table cells)
src/lib/auth/          password, session, rate-limit, totp, trusted-proxy, dal, reauth (password + code before a change that
                       matters), passkeys (WebAuthn options and checks), passkey-rules (relying party, names, challenge store;
                       plain), passkey-challenges (pending challenges and their cookie), password-reset (a new password set from the server;
                       cron-safe), terminal-prompt (hidden typing in a terminal)
src/lib/actions/       server actions: auth, security, passkeys (passkey sign-in, add, rename, remove), ai-access (make and revoke AI tokens), household, accounts, connections, transactions, ui,
                       budget, recurring, investments (holdings, lots, quotes, target mix, fund costs), imports, plan-import (a retirement plan's statements: preview, import), transfers, property, manual-transactions,
                       categories, debt, goals, bonuses, retirement (save and remove plans), reports (saved reports), palette (Ctrl/Cmd+K lists), taxes (tax lines of categories and transactions), paystubs
                       (paystubs, Paperless link and check), contributions (own 401(k)/HSA limits settings), email (alerts inbox, cards, check now), receipts (delete),
                       fees (a transaction's fee kind), refunds (expect, confirm, settle by hand, cancel, reopen, stop), cards (typed limit and closing day), statements (lock, PDF lock, unlock), history (a transaction's history),
                       collections (new collection, items, sales, transaction links, photos, price links and searches, alerts,
                       cost lines, PSA cert lookups, card photo reads, the household's PSA key)
src/lib/data/          server-only reads (always take an AuthContext, always DAL-filtered):
                       accounts, transactions, household, settings (sessions, the caller's own passkeys), setup, reports (shared line items,
                       flows, category masking, net-worth series), overview, budget, recurring, investments,
                       transfers (suggestions, linked pairs, link candidates), coverage (data coverage page,
                       Overview stale note), report-pages (the Reports pages and their CSVs), categories
                       (categories page, group choices), performance (investment performance, price trends),
                       forecast (per-account cash forecast, low-balance warnings; cron-safe), debt (debt
                       planner: cards and loans with their terms, payment hints), goals (goal progress,
                       account and category choices, export rows), taxes (tax year lines, category setup),
                       paystubs (own paystubs, deposit matches, expected W-2, withheld; Paperless link view),
                       paystub-rows (reading `paystubs` rows; cron-safe), pay-history (own pay over the years), contributions (own 401(k)
                       and HSA pace, limits settings), bonuses (own planned
                       bonuses, where they can go, past ones off the paystubs), retirement (own plans, the accounts they
                       can start from, hints from paystubs and spending),
                       email (own inbox, cards with counts, recent emails, account choices), subscriptions
                       (subscription audit rows and totals; cron-safe), palette (the Ctrl/Cmd+K palette's lists),
                       saved-reports (saved reports, watchlists; cron-safe), refunds (expected refunds, suggestions, counts, row marks;
                       cron-safe), cards (card use, closing days, cash buffer; cron-safe), statements (Statements tab, the
                       reconcile view, PDF statements; cron-safe), history (a transaction's changes; cron-safe),
                       target-mix (the family's and the caller's own target mix; cron-safe), ai-access (the AI tools' transaction search;
                       cron-safe), collections (collections and their items, link choices, Collectibles sold, export rows, price alerts; cron-safe)
src/lib/finance/       merchant, categorize, transfers, splits, sharing (shared membership), polarity
                       (invert_sign), merge (duplicate feeds: fold, unfold, promote), feed-match (which transactions two feeds share;
                       plain), merchant-backfill (names stored before accents were kept; cron-safe), household-currency (changing it; cron-safe), duplicates (suggestions;
                       plain), default-categories, budget (rollover/pace/safe-to-spend math),
                       recurring (detection + occurrence matching), investments (asset class, lots, exact
                       decimal display), coverage (balance checks, gaps, freshness), reports (periods,
                       cash flow, category matrix, year over year, merchants) + report-csv, performance
                       (contributions vs growth, Modified Dietz), category-edit (names, group kinds), forecast
                       (daily projection, card payments, everyday rate, low-balance rule), price-levels (price
                       steps in a run of charges), cadence (every two weeks or twice a month) and business-days (bank holidays), subscriptions (yearly cost, price changes, audit flags), paychecks (paydays and pay
                       planned from paystubs) — all pure,
                       unit-testable; balance-history (derived daily balances), manual-entries (where a
                       hand entry moves a balance; cron-safe), lots (a manual holding's tax lots, written under the
                       account's lock; cron-safe), after-save (transfers and balance history once a change is committed;
                       never fails the save; cron-safe), entry-input (typed amount and date checks;
                       plain, browser + server), typed-balance (a typed balance's sign, what a minus means; plain, browser + server), debt (debt terms, payoff simulation, avalanche/snowball;
                       plain, browser + server), goals (months left, needed a month, pace, finish month,
                       status, envelope points; plain, browser + server), tax (lines, placement, year summary,
                       suggestions; plain) + tax-csv, paystubs (employers, expected W-2, gaps, deposit matching;
                       plain), pay-history (years, raises, bonuses from the earnings lines; plain), contribution-plan (401(k)/HSA
                       off the stubs; plain) + contributions (limits, pace; plain, browser + server), bonuses (planned bonuses as debt and
                       goal money; plain, browser + server), past-bonuses (what past ones came to; plain), retirement (retirement projection, what lasts,
                       simulated markets, inputs; plain, browser + server), rule-split
                       (split rules to the cent; plain), overview-layout (each person's Overview cards; plain), budget-year
                       (the year view; pure) + budget-csv, money-flow (the Sankey's sides; pure), custom-report (custom
                       report definitions, filters, grouping; plain), watchlists (a target's state and pace; plain), fees (fee wording,
                       kinds, home loans, the fee summary; plain), refunds (suggestions, late, forecast day, typed input; pure),
                       refund-carry (refunds following replaced rows; cron-safe), cards (card use, closing day, cash buffer; plain),
                       reconcile (statement periods, difference, pre-ticked rows, lock order; plain), change-history
                       (actor and change labels, grouping; plain), history-log (split parts and held changes; cron-safe),
                       statement-locks (counts; cron-safe), benchmarks (market comparison: total-return index, 60/40
                       blend, the same money in a fund; plain), target-mix (shares, dollars to move, new money; plain,
                       browser + server), fund-fees (fund costs, their drag over time; plain, browser + server), dividends
                       (a year per share, schedule, next ex-date, yields; plain, browser + server), collections (an item's worth on a
                       day, gains, held over a year, part sales, the year's sales, typed input; plain), collection-balance
                       (a collection's balance history from its items; cron-safe), statement-balance (a PDF statement's balances on an
                       account kept by hand, Undo of any import there, an entry changed or deleted; cron-safe), balance-replay (such an
                       account's balances worked out again from what decided them; plain), collectible-prices (metal and card prices, purity,
                       market worths, alert crossings; plain), card-scan (graders' certs, label barcodes, printed numbers, PSA's
                       and the AI's answers; plain), card-text (a card photo's OCR lines → name, number, set code; ordering the
                       matches; plain), card-images (catalog picture paths and addresses; plain), plan-history (a retirement
                       plan's statements as days: units, prices, exchanges, splits; pure), plan-import (writing and removing a
                       plan import's days; cron-safe)
src/lib/mcp/           read-only AI access: token.ts (make, hash, Bearer header, rate window; plain server), rules.ts (limits, names;
                       plain), protocol.ts (MCP JSON-RPC; plain), tools.ts (the read-only tools; cron-safe), auth.ts (token sign-in,
                       own list, revoke all; server-only)
src/lib/market/        quotes.ts: yahoo-finance2 refresher + `security_prices` cache + daily price history and dividends, a fund's
                       daily closes and splits, funds by name (cron-safe);
                       symbols.ts: a holding's Yahoo symbol, failed or not on Yahoo (plain); history.ts: where a fetch starts, dividends and splits (with ratios) from a chart answer, fund search
                       spellings (plain); card-prices.ts: TCGdex and
                       Scryfall (cron-safe); collectible-history.ts: stored collection prices (cron-safe); collectibles.ts: the
                       daily collection price job (cron-safe); psa.ts: PSA cert lookups and the household's daily count (cron-safe)
src/lib/notify/        notification engine, web push, VAPID, alert/digest jobs (cron-safe)
src/lib/ai/            categorizer.ts: OpenAI-compatible batch categorization (shared accounts on auto-run);
                       transfers.ts: AI review of transfer suggestions (cron-safe); run-again.ts: one run at a time, once more for
                       what arrived meanwhile (plain); card-photo.ts: reads a card from a photo (opt-in, on request)
src/lib/import/        csv.ts: CSV parsing/mapping + zod payload schemas (plain module, browser + server);
                       overlap.ts: duplicates between the files of a multi-file import (plain); bulk-run.ts: its files one
                       by one, stopping and going on after a lost answer (plain);
                       statement.ts: PDF statement parser (plain); plan-statement.ts: a retirement plan's quarterly
                       statement + its zod checks (plain); pdf-text.ts + pdf.worker.ts: pdfjs text
                       extraction in a Web Worker (browser only); paystub.ts: paystub parser (positional
                       columns, OCR text, summary tables, earnings lines; plain); sha256.ts: file hash (plain);
                       receipt-text.ts: a receipt's total, date and sender (plain); receipt-ocr.ts: reads a receipt in the
                       browser (PDF text or tesseract.js OCR; browser only); barcode.ts: a slab label's cert barcode
                       (BarcodeDetector, else zxing-wasm; browser only); card-ocr.ts: reads a card photo (tesseract.js,
                       straightened, the bottom band again; browser only)
src/lib/email/         imap.ts (read-only IMAP reader), message.ts (MIME decoding), sender.ts (DKIM/DMARC
                       check), text.ts, parsers/ (one per bank), plan.ts (pure: amounts, duplicates,
                       confirming), ingest.ts (checks, cards, applying, the cron job), aad.ts; all cron-safe
src/lib/paperless/     client.ts: read-only Paperless-ngx client (server-only); aad.ts: the token's AAD; address.ts: who may use which server
                       (plain); allowed.ts: the household's list, changed under its lock
src/lib/property/      info.ts (property details schema, Zillow/Redfin links; plain), valuation.ts (RentCast
                       AVM, monthly cap, re-value job; cron-safe)
src/lib/backup/        format.ts (file format + key derivation), household.ts (export/inspect/verify/restore),
                       scheduled.ts (nightly backups, folder status), upgrades.ts (what migrations changed in stored rows, for a restored
                       older backup; cron-safe), retention.ts (file names + pruning, pure), constants.ts (limits shared with the UI)
src/lib/db/            index.ts (db, Tx), schema/, actor.ts (who a change is credited to, the lock bypass; cron-safe)
src/lib/http/          same-origin.ts (CSRF guard for cookie-authenticated Route Handlers), fetch-failure.ts (outbound fetch failures by kind),
                       csp.ts (every page's Content Security Policy; plain), client-address.ts (who a request came from; plain), peer-address.ts (the socket's own address), destination.ts (which
                       addresses a typed host may lead to; plain)
src/lib/currencies.ts  the currencies a household can count in (plain)
src/lib/legacy-names.ts  the app's first name where stored data depends on it: never change these (plain)
src/lib/log-error.ts   loggableError: what of an error is safe to log (plain)
src/lib/plain-issue.ts plainIssue: what was wrong with something sent, in plain words (plain); copy-text.ts: the clipboard, http pages included (browser)
src/lib/in-batches.ts  a change to any number of rows, 500 at a time (browser)
src/lib/call-action.ts callAction, formAction: a server action called from a form, a lost connection as an error (browser);
                       use-save-once.ts: the id a form's save keeps until it is answered (browser); save-once.ts: the same
                       save done once (plain), used by actions/run-save.ts; read-again.ts: refresh once the app answers
                       (browser); random-id.ts: a UUID made in the browser, http pages included
src/lib/receipts/      format.ts (types by bytes, JPEG metadata strip, file names, limits; plain), prepare.ts
                       (browser: re-encode photos), store.ts (files on disk, folder checks, sweep; cron-safe), collection-receipts.ts
                       (removes unused collection cost receipts; cron-safe)
src/lib/storage/       folder.ts (folder exists / writable / mapped from the host / free space; cron-safe)
src/lib/providers/     see §5
src/lib/demo/          seed.ts (shared by scripts/seed.ts), constants.ts (demo users/password)
scripts/               migrate.ts, seed.ts, books-check.ts, check-ledger-integrity.ts (bundled as ledger-integrity.mjs), reset-password.ts,
                       build-scripts.mjs (bundled to dist/scripts/*.mjs for Docker),
                       notices.mjs (the licences of everything the built app contains → public/third-party-notices.txt, linked at the foot of
                       Settings; before dev and build, generated like ocr-assets; a package, on any system, that only names a licence without a text here (scripts/licences/) fails the build:
                       try it with `npm ci --os=linux --cpu=x64 --libc=musl` in a scratch folder),
                       copy-ocr.mjs (copies tesseract.js's worker, cores and English data to public/ocr-assets before dev and
                       build; generated, so out of git, the Docker context and tree-hash.sh)
docker/entrypoint.sh   migrate -> optional SEED_DEMO_ON_EMPTY seed -> node server.js
deploy/unraid/         Unraid: Docker-tab templates (templates/*.xml) + build-image.sh, or compose + env
                       template for Compose Manager Plus (appdata bind mount; WYVERN_SRC only to build there); guide
deploy/tree-hash.sh    fingerprint of the files the image is built from (names + contents; GNU tools)
src/lib/books/         check.ts: the books check (read-only; scripts/books-check.ts prints it); ledger-integrity.ts:
                       plain-SQL ledger rules per household (read-only; scripts/check-ledger-integrity.ts prints it)
.github/workflows/checks.yml   what GitHub runs on every push and pull request: types, lint, unit tests, build, the three database suites, the
                       demo's books, and docs/wiki/installing.md followed step by step with Docker Compose (GitHub's own actions only, pinned
                       by commit, no secrets, read-only; skipped on any other server)
.github/workflows/release.yml  a version: on a tag `v<version>`, every check, an image per architecture (amd64, arm64) started and tried before it is pushed to
                       ghcr.io/aftermathlk/wyvern-money (`<version>`, `<major.minor>`, `latest`), a signed record of its code, the release with docker-compose.yml
                       and env.example, then an install from those alone. Run by hand it publishes nothing (a rehearsal)
CHANGELOG.md           what's new in each version; its part becomes the release's notes (.github/release-notes.sh)
docs/                  architecture.md (the short version of this file for people: keep it true when a folder, a rule or a check changes) + wiki/ (installing, using and running the app; how it is protected) + deployment-checklist.md + images/ (pictures and a tour of the
                       demo household, never of real data; no metadata)
LICENSE, SECURITY.md, CONTRIBUTING.md   AGPL-3.0; reporting a security problem; bug reports and changes
README.md              what it is, how to run and develop it, where the docs are
```

## 8. New feature guardrails

Check every new feature against this list before calling it done (details in §2-§4).

- **Ledger writes** (anything that changes `transactions` or `transaction_splits`): name the actor (`setActor` /
  `asActor`); take row locks in id order (`lockTransactionRows`, a pair's partner included), before reading
  what the new value is worked out from (a list kept in JSON above all: `finance/lots.ts`); a dialog's save sends the
  `version` it showed and refuses a moved one (`sameVersion`, `CHANGED_MEANWHILE`); return the post-trigger
  `version` (`{ version }` / `{ versions }`); re-check the accounts inside the transaction (`requireActiveAccount`
  before, `recheckActiveAccounts` in it; FOR UPDATE before FOR SHARE); never split one side of a transfer
  (`carrySplitTo`).
- **New tables and stored ids:** a household-owned table goes into backup `TABLES` (parents first), an encrypted column
  into `SECRETS` and a migration's change to stored rows into `ROW_UPGRADES`; single-column foreign keys are checked on restore by `checkReferencesStayInside` on their own, but an
  id kept inside JSON must be listed in `JSON_REFERENCES`. A table that points at ledger rows, accounts or members joins
  the `outside-household` rules in `src/lib/books/ledger-integrity.ts`, and a new ledger identity gets its own rule there
  (and a books check in `src/lib/books/check.ts` when a page's figure depends on it).
- **What a page loads:** from this server only, or its host joins `src/lib/http/csp.ts`; libraries' own files are served from `public/`, never a CDN.
- **Outbound calls:** a fixed host or an allow-list (`isAllowedPushEndpoint`, `isSimplefinUrl`, the household's Paperless servers), or for a
  host a person types `guardedLookup` / `refuseTypedAddress` (`http/destination.ts`; an address that hides an IPv4 one, NAT64 or 6to4, is judged by it); https, `redirect: "error"`, a timeout,
  answers checked with zod, failures by kind (`fetchFailureKind`) and never the remote body; log with `loggableError`
  only. A saved key or token whose address can be changed must be typed again with the new address
  (`keyMustBeTypedAgain`).
- **After the commit:** what follows a saved change (matching transfers, rebuilding balance history) goes through
  `afterLedgerSave` (`finance/after-save.ts`): logged, never thrown, since a save reported as failed is entered twice; read
  figures for the answer inside the transaction.
- **Calls from the browser:** a component never awaits a server action directly (ESLint checks): `callAction`
  (`src/lib/call-action.ts`; reads pass `NO_ANSWER_READ`) turns a lost connection into an ordinary error (`lost` tells it from
  a refusal) instead of the error page, which loses what was typed; a `useActionState` form uses `formAction`. A form that *adds*
  something calls `useSaveOnce`, and its action takes `saveId?` and runs through `runSave` (`actions/run-save.ts`; an edit
  passes undefined): the same save sent again after a lost answer gives the first answer (in process memory, 30 minutes,
  `SaveOnce`), and other details under the same id are refused, saying the first try was saved. Hand entries and imports keep
  their own ids in the database instead. After a call, refresh with `readAgain(router, res)` when it may have failed: a
  `router.refresh()` while the app is unreachable makes the browser load its own error page. `ReadAgainOnClose`, in every
  dialog, sheet and alert dialog, does it for a form closed after a lost save. Progress shown around a call is cleared in
  `finally`.
- **Access:** every action and MCP tool takes the person from the session (`requireSession`, or the token's
  AuthContext), reads through `src/lib/data/*` / `accessConditions`, and checks `requireAccountAccess` /
  `requireTransactionAccess` with `"editor"` to change and `"viewer"` to read; personal things (categories, rules,
  paystubs, plans, bonuses, alerts) answer "Unknown …" to anyone but their owner, whatever the role. An MCP tool only reads
  and joins the books check's privacy test. A change that matters (backups, security, tokens) asks for
  `confirmPasswordAndCode`; a cookie-authenticated Route Handler that changes state checks `isSameOrigin` first.

## 9. Rules of engagement for future sessions

- Verify each phase: `npm run typecheck`, `npm test`, `npm run build`, migrations applied to a real
  PostgreSQL 16, Demo Mode pages render with zero console errors, `npm run books:check` passes on the demo
  data.
- A new rule the app's figures depend on (a total that must equal another, an identity) gets a check in
  `src/lib/books/check.ts`: counts, months and scopes in its output, never amounts.
  New pure logic (money, parsing, finance math) gets a `*.test.ts` beside it; keep fixtures synthetic,
  never real statements or account data.
- Keep the stack to two containers (`app`, `db`). Background work = `node-cron` in-process.
- A step changed in `docs/wiki/installing.md` (installing, updating, going back) changes in the `install` job of `.github/workflows/checks.yml` too: the job
  is what tries the Compose route (the ready-made image: `release.yml`).
- **A new version:** `npm version <x.y.z> --no-git-tag-version` (package.json and its lock file; Settings → System shows it), its part in `CHANGELOG.md`
  (say **changes the database** when a migration came, since going back then needs the copy from before), and only then the tag `v<x.y.z>` on a `main` whose
  checks are green. A published version is never replaced: a mistake gets the next number. The compose files, `.env.example`, both Unraid files and the
  template name the image; nothing in it may need a file from the code folder, since most people have only the two release files.
- The Dockerfile must build with the classic builder too (Unraid often lacks buildx): no
  `RUN --mount`, no `# syntax=` directive. Keep `deploy/unraid/docker-compose.yml` and
  `deploy/unraid/templates/*.xml` in step with the root `docker-compose.yml` when services, env vars or
  healthchecks change.
- Deploys follow `docs/deployment-checklist.md`; a new host folder, path or env
  var also goes into the Unraid guide, the templates and the checklist's "Before" notes. `tree-hash.sh`
  must cover every file the build reads (a new top-level build input goes into its list).
- Treat an empty env var as unset (`process.env.X?.trim() || default`, never `?? default`): Unraid
  Docker-tab templates pass every variable, blank ones included.
- Any new query over financial data must go through `src/lib/data/*` or the DAL helpers so account
  isolation is enforced in one place. Add the scope filter, never bypass it "for admins".
- When adding a provider: new folder under `src/lib/providers/<id>/`, implement `ProviderAdapter`,
  register in `registry.ts`, add enum value via migration. Nothing else should change.
- When adding a household-owned table: add it to `TABLES` in `src/lib/backup/household.ts` (parents
  first) or backups silently leave it out; instance-wide state belongs in `system_settings` instead.
- Production smoke test without Docker: `npm run build`, copy `.next/static` and `public` into
  `.next/standalone`, then `node server.js` there with the env passed explicitly (it doesn't read `.env`).
