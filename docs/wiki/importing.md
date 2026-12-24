# Importing

Use **Import** to bring in history from a bank's CSV download or a PDF statement. Imports are safe to repeat:
a row that is already in the app is skipped.

## Before you start

- Import older history into the account it came from. Pick the right account on every file; the app guesses
  it from the account's last digits (in the file name, or printed on the statement), then from the account name.
- An account with no digits in its name has to be picked by hand. With several PDF statements of the same card,
  choose the account on one: the others with the same last digits fill in.
- Files can be large. Up to **60 files** at once.

## CSV files

![The Import page: drop CSV files or PDF statements](../images/import.webp)

1. Go to **Import**, then drop one or more CSVs on the page, or click the box ("Choose CSV files or PDF
   statements, or drop them here").
2. The app reads the file in your browser (nothing is saved until you confirm) and detects the delimiter,
   date format and decimal comma.
3. Check the **column mapping**. Map one amount column, or separate debit and credit columns, and tick
   *Invert* if the bank's signs are reversed.
   For a credit card, purchases must come out as money spent: if the app says the signs look reversed, press
   **Switch signs**.
4. Check the **preview**: new rows, rows already in the app, and rows that look like duplicates.
5. **Import**. Rules and merchant memory run on the new rows, and transfers are detected.

Mappings are saved per format. Next time a file has the same headers, the saved mapping applies itself.

Accents and symbols come through whichever way the bank saved the file (older Windows files and Excel's "Unicode text"
included).

Some banks (a few store cards, for one) leave out the column names. Map the columns by number, and apply
a saved mapping from **Saved mapping**. Rows for $0.00, such as a card's "interest charge" lines, are left out.

## PDF statements

Drop a PDF statement the same way. The app reads the text layer in your browser; it does not use OCR or AI.

- A **scanned** PDF (a photo or image of a page) is refused with a message. Download the statement as a
  text PDF or CSV from the bank instead.
- A **password-protected** PDF is refused too; open it, save an unlocked copy, and import that.
- The app finds the statement period, the opening and closing balances, and each row, then checks that
  opening balance + rows = closing balance to the cent. Sub-dollar amounts such as `.25` are handled.

### Statement balances

When a statement adds up, the app also records its **opening and closing balances** on their dates. These
anchor the account's daily history, so net worth moves on the right days. Undo removes them too. A bank sync later the
same day updates the account's current balance and leaves the statement's.

On an account **you keep by hand** (no bank connection), the balance also follows the newest statement: its closing balance plus
the transactions after it. A balance you typed for that day or a later one always stays. Undo makes every balance what it would be had you never imported
the statement: a purchase you added by hand in the meantime counts, whatever order you undo things in.

If a statement does **not** add up, the preview says so. You can tick **Record its printed balances anyway**
to record them regardless. Use it only when you have checked the printed numbers yourself: a mismatch
usually means a row is missing or unreadable.

### Card statements and dates

A card statement can list a purchase on the day it was made, even when that day falls in the previous
statement period (bought the day before it closed, posted after). The app keeps that in mind, so the
purchase is not flagged as a duplicate of a row from a separate statement.

## Retirement plan statements (401(k))

A 401(k)'s quarterly PDF statements can fill in the account's history from before it was connected. Drop all of
them at once (the screen opens by itself when it recognizes them) and pick the account. Nothing is saved until you
press **Import history**.

- **What you get:** a balance and holdings for every day from the first statement on, up to the day before the
  account's own history starts. Each quarter ends on the statement's own balance; the days in between are worked out
  from each fund's units (from the statement's rows) and its daily prices.
- **Prices:** a fund with a ticker uses its own daily closes, scaled so they land exactly on the prices the statement
  prints. A plan-only fund without a ticker follows a listed share class of the same fund when one tracks it closely
  (the screen shows which, and how closely); otherwise its printed prices are joined by straight lines. You can change
  the choice per fund. To find the prices, the fund's ticker or name goes to Yahoo Finance as soon as you pick the account;
  nothing else from the statement does.
- **Exchanges between funds** that the statement shows only as totals are dated to the day whose prices match the
  dollars moved. The screen lists each one.
- **Contributions, fees, credits and dividends** from the statements are added as transactions, but only those dated
  before the account's own transactions begin, so nothing is counted twice.
- **After the last statement**, up to three months are carried at that statement's units and each day's prices,
  without the contributions since. When the next statement comes, undo this import and import every statement again
  together (an account holds one plan import at a time).

Investments → Performance then reaches back to the first statement: contributions count as money added, price moves,
dividends and fees as growth.

## Bulk import (several files at once)

Drop several files together. The app groups them by header format, so each group needs one mapping, and
each file gets its own account. The preview then compares the files with each other and with what's already in
the app:

- **Already here**: the same row is in the app.
- **Repeated in another file**: the same row appears in two of the files you picked (for example two
  overlapping date ranges). It is imported once.
- **New**: imported.

**This check saves nothing.** Press **Import** (above or below the list) to add the rows; if you leave the page first,
nothing is kept. Each file is saved as its own import batch, listed under **Settings → Data & backup**.

## Duplicates

The app treats a row as already in the app when it matches an existing row in the same account on the same
amount, with a date within a few days (the exact date is preferred). Rows that match exactly the same way
from a statement that closes on a different date are kept, not dropped, so two identical purchases on one
day both come in. Each existing row stands for one row of the file: if you imported one of two identical
purchases earlier and the next export lists both, the second is new and is added. A row marked as a
duplicate that you tick anyway is added too.

A row that matches a transaction recorded from a bank alert email is shown as "confirms … from an alert
email". Importing confirms that transaction (it takes the file's description) instead of adding the row
again. See [Email alerts](email-alerts.md#when-the-statement-arrives).

If you see a duplicate the app did not catch, check the account first: importing the same history into two
different accounts creates two copies. Merge the accounts instead (see
[Connecting accounts](connecting-accounts.md#merged-duplicate-feeds)).

## Undo

Every import is listed under **Settings → Data & backup → CSV imports** (PDF statements too).

- **Undo** reverses one import exactly: its rows, and any balances it recorded.
- **Undo all** (after a bulk import) reverses every file in that batch.
- A day whose balance you typed after the import stays as you typed it.
- If the connection drops or the app restarts halfway, the import stops and lists what became of each file. Press
  **Import the rest** once you're back online: no file is imported twice.

Undoing an import that held a balance restores any balances it replaced. Transactions from alert emails
that it confirmed stay, back as they were before the import, and an alert that found its purchase already in the file is
recorded as a transaction of its own. If the file's account was merged into another one, unmerge it first (**Accounts**, the
⋯ of its *Also from…* line), or show that copy instead; its rows still belong to the import then.

## Tips

- Save the mapping the first time, so later files of the same format need no setup.
- You can import a balance-only CSV (dates and balances) to fill net-worth history without transactions. When a day has
  several balances, its last one counts: the screen says which row that is, going by whether the file starts with the
  newest or the oldest day, and you can change it.

---

## Under the hood

- CSV parsing: `src/lib/import/csv.ts` (plain module, browser and server). Overlap checks between files:
  `src/lib/import/overlap.ts`. Statement parser: `src/lib/import/statement.ts`. PDF text extraction:
  `pdf-text.ts` + `pdf.worker.ts` (pdfjs-dist in a Web Worker).
- Actions re-validate every row: `src/lib/actions/imports.ts`. Batches are `import_batches` rows (undo reads
  `details`, including `details.statement` and `details.closing`).
- Stable IDs: `external_id = "csv:" + sha256(account|date|amount|desc|occurrence)`. Repeats of the same row
  on one day get increasing occurrence numbers (`rowOccurrences`).
- Balance history: `src/lib/finance/balance-history.ts`. See [Matching and transfers](matching-and-transfers.md)
  for transfer detection after an import.
- Retirement plan statements: reader `src/lib/import/plan-statement.ts`, days and prices
  `src/lib/finance/plan-history.ts`, writes and Undo `src/lib/finance/plan-import.ts`, actions
  `src/lib/actions/plan-import.ts`. Balances are `source = 'statement'` on statement days and `'priced'` between;
  rows carry `external_id = "plan:" + sha256(…)`; the batch is `kind = 'plan'`.
