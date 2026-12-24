import "server-only";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { households, users } from "@/lib/db/schema";

/** First-run detection: /setup is only available while no user exists. */
export async function hasAnyUser(): Promise<boolean> {
  const rows = await db.select({ one: sql<number>`1` }).from(users).limit(1);
  return rows.length > 0;
}

/** True when the only household on this server is the Demo Mode household (show demo logins). */
export async function isDemoOnlyServer(): Promise<boolean> {
  const rows = await db.select({ isDemo: households.isDemo }).from(households).limit(2);
  return rows.length === 1 && rows[0].isDemo;
}

export async function getUserByEmail(email: string) {
  return db.query.users.findFirst({ where: eq(users.email, email.toLowerCase()) });
}
