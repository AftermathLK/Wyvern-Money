# Receipts

Attach a photo or PDF of a receipt to any transaction: the paper slip from the hardware store, an e-receipt
screenshot, the invoice for a repair. The files stay on your own server.

## Attach a receipt

1. On **Transactions**, open a transaction's **⋯** menu and choose **Attach a receipt…**.
2. Then either:
   - **Take a photo** opens the camera on a phone, or
   - **Choose files** picks photos or PDFs (several at once), or
   - drag files onto the box on a computer.
3. Each file is attached as soon as it's ready. A paperclip appears next to the payee, with a count when there's
   more than one.

Press the paperclip (or **Receipts (n)…** in the menu) to see them again. **Open** shows a receipt in a new tab,
**Save** downloads it, and the bin deletes it (it asks first).

To find every transaction with a receipt, pick **With receipts** in the status filter.

## What happens to a photo

Before a photo leaves your phone or computer, the app redraws it as a JPEG at most 2400 pixels on its longer side.
That keeps receipts small (usually 100 to 500 KB) and drops the photo's hidden details, including **where it was
taken**. A transparent screenshot gets a white background. The server strips those details again in case a photo
arrives some other way. PDFs are kept exactly as they are.

- Photos and PDFs only. HEIC photos from an iPhone work wherever the browser can open them; Safari can.
- 10 MB per file, 10 receipts per transaction.
- The same file can't be attached to one transaction twice.

## Who sees receipts

A receipt follows its transaction: whoever can see the transaction can see and download its receipts. Members with
**editor** access to the account can attach and delete them; **viewers** can only look. A receipt on your personal
account is never shown to anyone else, whatever their role. Receipts are never sent to the AI and aren't read by
OCR. (A collection's cost receipts are the one exception, read only on your own device: see
[Investments → Collections](investments.md#collections).)

## When transactions change

- **A pending charge posts.** Its receipts move to the posted transaction (with its category and notes).
- **Merged duplicate feeds.** Receipts move to the transaction that's kept.
- **Deleting a hand-entered transaction** (or an unconfirmed alert-email one) deletes its receipts too; the dialog
  says how many.
- **A transaction disappears another way** (the bank removes it, an import is undone, an account is deleted, a
  backup is restored): its receipts go with it. The files stay on the server for 30 days before they're
  removed, so restoring a recent backup brings them back.

## Backups

Household backups list each receipt (name, size, date) but don't carry the files, so they stay small. Photos of
collection items are kept the same way, in the same folder.
Restoring on the same server finds the files again. To move to another server, copy the receipts folder too,
or the receipts show as missing. **Export my data** lists your receipts by name.

## Tips

- Snap the receipt at the till and attach it once the charge shows up as pending: it follows the charge when it posts.
- For a warranty or a big purchase, add a note too ("2-year warranty, ends Mar 2029") so it shows up in search.
- An admin can see where receipts are stored and how much room is left on **Settings → System → Receipts**, with how many of them are
  on accounts they can see.

---

## Under the hood

- Table `transaction_receipts` (`src/lib/db/schema/transactions.ts`, migration `0013`): household, transaction
  (cascade), uploader (set null), file name, type, size, SHA-256; unique per transaction + SHA-256. In backup
  `TABLES` (rows only).
- Files: `RECEIPTS_DIR/<householdId>/<receiptId>` with no extension (`/receipts` in the image, `./receipt-files`
  outside Docker). `src/lib/receipts/store.ts` (cron-safe) writes `.partial`, flushes, renames; folders 0700,
  files 0600. Uploads are refused while the folder is missing, not writable, under 200 MB free, or inside the
  container instead of mapped from the host (`src/lib/storage/folder.ts`, shared with nightly backups).
- Upload: `POST /api/receipts` (same-origin check, editor access, 404 "Unknown transaction." for anything the
  person can't see, 403 for viewers). The type comes from the bytes (`sniffReceiptType`: JPEG or PDF), never the
  name or the browser's claim; JPEG APP1/APP13/COM segments are removed (`stripJpegMetadata`). The browser
  side is `src/lib/receipts/prepare.ts`. `api/receipts` is left out of the proxy matcher so the body isn't
  buffered.
- Download: `GET /api/receipts/[id]` (viewer access, else the same 404 as a missing id; 410 when the row exists
  but the file doesn't). Images carry a sandbox CSP. PDFs open in a new tab because the app sends
  `X-Frame-Options: DENY`.
- Delete: `deleteReceiptAction` in `src/lib/actions/receipts.ts`. A manual transaction's delete removes its files
  at once.
- Carry-overs: the sync engine moves a replaced pending row's receipts to its posted row (`insertAll`, and the
  deferred removal for Plaid's `removed` + `pending_transaction_id`); `finance/merge.ts` moves them in a fold.
- Cleanup: the hourly housekeeping job (`sweepReceiptFiles`) removes files no row points at after 30 days and
  unfinished uploads after an hour. Only names it writes (uuids) are touched.
