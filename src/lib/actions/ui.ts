"use server";

import { and, eq, isNull } from "drizzle-orm";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { MONTH_COOKIE, SCOPE_COOKIE, SIDEBAR_COOKIE } from "@/lib/auth/constants";
import { requireSession } from "@/lib/auth/dal";
import { cookieSecureMode } from "@/lib/env";
import { isISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { notifications, users } from "@/lib/db/schema";
import { isDefaultOverviewLayout, normalizeOverviewLayout, overviewLayoutSchema } from "@/lib/finance/overview-layout";
import { SCOPES } from "@/lib/scope";
import { runAction, UserFacingError } from "./result";

const ONE_YEAR = 60 * 60 * 24 * 365;

async function setPrefCookie(name: string, value: string) {
  const store = await cookies();
  store.set(name, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecureMode() === "true",
    path: "/",
    maxAge: ONE_YEAR,
  });
}

/** The caller's own Overview layout (cards shown, order, widths); null or the default clears it. */
export async function saveOverviewLayoutAction(input: unknown) {
  return runAction(async () => {
    const auth = await requireSession();
    const layout = input === null ? null : normalizeOverviewLayout(overviewLayoutSchema.parse(input));
    const stored = layout && !isDefaultOverviewLayout(layout) ? layout : null;
    await db.update(users).set({ overviewLayout: stored, updatedAt: new Date() }).where(eq(users.id, auth.user.id));
    revalidatePath("/overview");
    return null;
  });
}

/** Global Scope Switcher. The value only narrows what the DAL already allows. */
export async function setScopeAction(scope: string) {
  return runAction(async () => {
    await requireSession();
    const value = z.enum(SCOPES).parse(scope);
    await setPrefCookie(SCOPE_COOKIE, value);
    revalidatePath("/", "layout");
    return value;
  });
}

export async function setMonthAction(month: string) {
  return runAction(async () => {
    await requireSession();
    if (!isISOMonth(month)) throw new UserFacingError("Invalid month.");
    await setPrefCookie(MONTH_COOKIE, month);
    revalidatePath("/", "layout");
    return month;
  });
}

export async function setSidebarCollapsedAction(collapsed: boolean) {
  return runAction(async () => {
    await requireSession();
    await setPrefCookie(SIDEBAR_COOKIE, collapsed ? "collapsed" : "expanded");
    return null;
  });
}

export async function markNotificationReadAction(id: string) {
  return runAction(async () => {
    const auth = await requireSession();
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, z.uuid().parse(id)), eq(notifications.userId, auth.user.id)));
    revalidatePath("/", "layout");
    return null;
  });
}

export async function markAllNotificationsReadAction() {
  return runAction(async () => {
    const auth = await requireSession();
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, auth.user.id), isNull(notifications.readAt)));
    revalidatePath("/", "layout");
    return null;
  });
}
