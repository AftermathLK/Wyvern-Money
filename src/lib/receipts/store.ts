/**
 * Receipt files on disk: `RECEIPTS_DIR/<householdId>/<receiptId>`, no extension (the type is in
 * `transaction_receipts`; collection photos' in `collection_photos`), no names from the person. Written as
 * `.partial`, flushed, then renamed, so a file is either whole or absent. Cron-safe: the housekeeping job
 * sweeps files whose row is gone.
 */
import { mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { db } from "@/lib/db";
import { collectionPhotos, collectionReceipts, transactionReceipts } from "@/lib/db/schema";
import { receiptsDir } from "@/lib/env";
import { folderStatus, type FolderStatus } from "@/lib/storage/folder";
import { isUuid } from "./format";

const PARTIAL = ".partial";
/** A file whose row is gone (its transaction was removed by a sync, an Undo or a restore) is kept this long. */
export const ORPHAN_GRACE_DAYS = 30;
/** An upload that never finished. */
const PARTIAL_GRACE_MS = 60 * 60 * 1000;

function fileFor(householdId: string, receiptId: string): string {
  if (!isUuid(householdId) || !isUuid(receiptId)) throw new Error("Bad receipt path");
  return path.join(receiptsDir(), householdId, receiptId);
}

export function receiptsFolderStatus(): Promise<FolderStatus> {
  return folderStatus(receiptsDir());
}

/**
 * Why receipts can't be stored right now, in words for the person; null when they can. A folder that
 * isn't mapped from the host would lose every receipt when the container is next recreated (an update),
 * so uploads wait until it is.
 */
export async function receiptsUnavailable(): Promise<string | null> {
  let s = await receiptsFolderStatus();
  if (!s.exists && !s.notAFolder) {
    await mkdir(s.path, { recursive: true }).catch(() => undefined);
    s = await receiptsFolderStatus();
  }
  if (!s.exists) return "The receipts folder is missing, so receipts can't be saved yet. The owner can check it in Settings → System.";
  if (!s.writable) return "Wyvern Money can't write to the receipts folder. The owner can check it in Settings → System.";
  if (s.mounted === false) {
    return "The receipts folder isn't mapped to a folder on the server yet, so receipts would be lost at the next update. The owner can check it in Settings → System.";
  }
  if (s.freeBytes !== null && s.freeBytes < 200 * 1024 * 1024) return "The server is almost out of space for receipts.";
  return null;
}

export async function writeReceiptFile(householdId: string, receiptId: string, bytes: Uint8Array): Promise<void> {
  const final = fileFor(householdId, receiptId);
  await mkdir(path.dirname(final), { recursive: true, mode: 0o700 });
  const partial = final + PARTIAL;
  const handle = await open(partial, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(partial, final);
}

/** The stored bytes, or null when the file is missing (e.g. a backup restored on another server). */
export async function readReceiptFile(householdId: string, receiptId: string): Promise<Buffer | null> {
  return readFile(fileFor(householdId, receiptId)).catch(() => null);
}

export async function removeReceiptFile(householdId: string, receiptId: string): Promise<void> {
  await rm(fileFor(householdId, receiptId), { force: true });
}

/**
 * Removes files no row points at any more, once they are ORPHAN_GRACE_DAYS old (a transaction deleted
 * by a sync, an Undo or a restore takes its receipt rows with it), and uploads that never finished.
 * Only names this module writes are touched.
 */
export async function sweepReceiptFiles(now = Date.now()): Promise<{ removed: number; partial: number }> {
  const root = receiptsDir();
  const households = await readdir(root, { withFileTypes: true }).catch(() => []);
  const folders = households.filter((d) => d.isDirectory() && isUuid(d.name));
  if (!folders.length) return { removed: 0, partial: 0 };
  // Collection photos and cost receipts live in the same folders.
  const known = new Set([
    ...(await db.select({ id: transactionReceipts.id }).from(transactionReceipts)).map((r) => r.id),
    ...(await db.select({ id: collectionPhotos.id }).from(collectionPhotos)).map((r) => r.id),
    ...(await db.select({ id: collectionReceipts.id }).from(collectionReceipts)).map((r) => r.id),
  ]);
  let removed = 0;
  let partial = 0;
  for (const folder of folders) {
    const dir = path.join(root, folder.name);
    for (const name of await readdir(dir).catch(() => [])) {
      const isPartial = name.endsWith(PARTIAL) && isUuid(name.slice(0, -PARTIAL.length));
      if (!isPartial && (!isUuid(name) || known.has(name))) continue;
      const s = await stat(path.join(dir, name)).catch(() => null);
      if (!s?.isFile()) continue;
      const age = now - s.mtimeMs;
      if (isPartial ? age < PARTIAL_GRACE_MS : age < ORPHAN_GRACE_DAYS * 86_400_000) continue;
      await rm(path.join(dir, name), { force: true });
      if (isPartial) partial++;
      else removed++;
    }
  }
  return { removed, partial };
}
