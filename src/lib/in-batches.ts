import type { ActionResult } from "@/lib/actions/result";
import { callAction, type CalledResult } from "@/lib/call-action";
import { BULK_LIMIT } from "@/lib/finance/bulk";

/**
 * A change to any number of rows, sent as many at a time as an action takes. A batch is saved whole or not at all, so when
 * one fails the message says how many were saved before it, and the rest aren't tried.
 */
export async function inBatches(ids: readonly string[], send: (ids: string[]) => Promise<ActionResult<{ updated: number }>>): Promise<CalledResult<{ updated: number }>> {
  let updated = 0;
  for (let i = 0; i < ids.length; i += BULK_LIMIT) {
    const res = await callAction(() => send(ids.slice(i, i + BULK_LIMIT)));
    if (!res.ok) return i === 0 ? res : { ...res, error: `The first ${i.toLocaleString("en-US")} of ${ids.length.toLocaleString("en-US")} were saved. Then: ${res.error}` };
    updated += res.data.updated;
  }
  return { ok: true, data: { updated } };
}
