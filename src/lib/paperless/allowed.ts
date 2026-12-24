import { eq } from "drizzle-orm";
import type { Tx } from "@/lib/db";
import { households } from "@/lib/db/schema";
import { PAPERLESS_ADDRESSES_MAX } from "./address";

/** The household's list of allowed Paperless servers, changed under the household row's lock so two changes at once both count. */
async function change(tx: Tx, householdId: string, next: (list: string[]) => string[] | null): Promise<boolean> {
  const [h] = await tx.select({ list: households.paperlessAddresses }).from(households).where(eq(households.id, householdId)).for("update");
  const list = h ? next(h.list) : null;
  if (!list) return false;
  await tx.update(households).set({ paperlessAddresses: list }).where(eq(households.id, householdId));
  return true;
}

/** False when the list is full. */
export const allowPaperlessServer = (tx: Tx, householdId: string, server: string): Promise<boolean> =>
  change(tx, householdId, (list) => (list.includes(server) ? list : list.length >= PAPERLESS_ADDRESSES_MAX ? null : [...list, server]));

export const forbidPaperlessServer = (tx: Tx, householdId: string, server: string): Promise<boolean> =>
  change(tx, householdId, (list) => list.filter((s) => s !== server));
