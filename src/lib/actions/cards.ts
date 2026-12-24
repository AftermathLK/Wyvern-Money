"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAccountAccess, requireSession } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { accounts } from "@/lib/db/schema";
import { cardDetailsSchema, type CardDetails } from "@/lib/finance/cards";
import { runAction, UserFacingError } from "./result";

const input = z.object({ accountId: z.uuid(), details: cardDetailsSchema.omit({ updatedAt: true }) });

/**
 * A card's typed limit and closing day, kept in `accounts.metadata.card` (syncs merge metadata, so they stay). Both
 * empty removes them. Anyone who edits the card may set them; everyone who sees it sees the same.
 */
export async function saveCardDetailsAction(raw: z.input<typeof input>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = input.parse(raw);
    const { account } = await requireAccountAccess(auth, d.accountId, "editor");
    if (account.accountClass !== "credit_card") throw new UserFacingError("Only credit cards have a limit and a closing day here.");
    if (account.mergedIntoId) throw new UserFacingError("This feed is merged into another account: set them there.");
    const details: CardDetails = { ...d.details, updatedAt: new Date().toISOString() };
    const empty = details.limitCents === null && details.closingDay === null;
    await db
      .update(accounts)
      .set({
        metadata: empty ? sql`${accounts.metadata} - 'card'` : sql`jsonb_set(${accounts.metadata}, '{card}', ${JSON.stringify(details)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(accounts.id, account.id));
    revalidatePath("/accounts/cards");
    return null;
  });
}
