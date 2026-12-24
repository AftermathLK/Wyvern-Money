import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { connections } from "@/lib/db/schema";

/** The person's "Manual accounts" connection, which every manual account they create hangs off. */
export async function getOrCreateManualConnection(user: { id: string; householdId: string }) {
  const existing = await db.query.connections.findFirst({
    where: and(eq(connections.householdId, user.householdId), eq(connections.userId, user.id), eq(connections.provider, "manual")),
  });
  if (existing) return existing;
  const [created] = await db
    .insert(connections)
    .values({
      householdId: user.householdId,
      userId: user.id,
      provider: "manual",
      displayName: "Manual accounts",
      institutionName: "Manual",
      status: "active",
    })
    .returning();
  return created;
}
