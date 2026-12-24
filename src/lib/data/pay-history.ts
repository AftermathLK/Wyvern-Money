import "server-only";
import { and, asc, eq } from "drizzle-orm";
import type { AuthContext } from "@/lib/auth/access";
import type { ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { paystubs } from "@/lib/db/schema";
import { payHistory, type PayHistory, type PayStub } from "@/lib/finance/pay-history";
import { earningsOf, figuresOf } from "./paystub-rows";

/** The caller's own paystubs with their earnings lines, oldest first. Another person's are never read, whatever the role. */
export async function loadPayStubs(auth: AuthContext): Promise<PayStub[]> {
  const rows = await db
    .select()
    .from(paystubs)
    .where(and(eq(paystubs.ownerUserId, auth.user.id), eq(paystubs.householdId, auth.user.householdId)))
    .orderBy(asc(paystubs.payDate), asc(paystubs.createdAt));
  return rows.map((r) => ({ id: r.id, employer: r.employer, payDate: r.payDate as ISODate, figures: figuresOf(r), earnings: earningsOf(r) }));
}

/** The caller's own pay over the years. */
export async function getPayHistory(auth: AuthContext, today: ISODate): Promise<PayHistory> {
  return payHistory(await loadPayStubs(auth), today);
}
