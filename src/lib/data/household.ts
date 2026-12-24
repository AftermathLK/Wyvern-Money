// Cron-safe (no `server-only`): background notification jobs reuse these reads with a system AuthContext.
import { eq } from "drizzle-orm";
import { cache } from "react";
import type { AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";

export interface HouseholdMember {
  id: string;
  displayName: string;
  email: string;
  role: "owner" | "admin" | "member";
  avatarColor: string | null;
  isActive: boolean;
  totpEnabled: boolean;
}

/** Members of the caller's household (household id always comes from the session). */
export const getHouseholdMembers = cache(async (auth: AuthContext): Promise<HouseholdMember[]> => {
  return db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      role: users.role,
      avatarColor: users.avatarColor,
      isActive: users.isActive,
      totpEnabled: users.totpEnabled,
    })
    .from(users)
    .where(eq(users.householdId, auth.user.householdId))
    .orderBy(users.createdAt);
});

/** Display name of the household's owner (for "only the owner can…" notes). */
export async function getHouseholdOwnerName(auth: AuthContext): Promise<string | null> {
  const members = await getHouseholdMembers(auth);
  return members.find((m) => m.role === "owner")?.displayName ?? null;
}
