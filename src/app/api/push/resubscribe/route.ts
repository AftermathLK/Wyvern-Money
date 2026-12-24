import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getAuth } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { pushSubscriptions } from "@/lib/db/schema";
import { isSameOrigin } from "@/lib/http/same-origin";
import { isAllowedPushEndpoint } from "@/lib/notify/push-endpoint";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  oldEndpoint: z.string().max(2048).nullable(),
  subscription: z.object({
    endpoint: z.url({ protocol: /^https$/ }).max(2048).refine(isAllowedPushEndpoint),
    keys: z.object({ p256dh: z.string().min(16).max(256), auth: z.string().min(8).max(128) }),
  }),
});

/**
 * Called by the service worker on `pushsubscriptionchange`: swap the rotated endpoint for the new
 * one. Only the signed-in user's own rows are touched; the device keeps its label.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid subscription" }, { status: 400 });
  const { oldEndpoint, subscription: s } = parsed.data;

  let label: string | null = null;
  if (oldEndpoint) {
    const [old] = await db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, oldEndpoint), eq(pushSubscriptions.userId, auth.user.id)))
      .returning({ label: pushSubscriptions.deviceLabel });
    label = old?.label ?? null;
  }
  const values = {
    userId: auth.user.id,
    p256dh: s.keys.p256dh,
    auth: s.keys.auth,
    deviceLabel: label,
    userAgent: req.headers.get("user-agent")?.slice(0, 300) ?? null,
    failureCount: 0,
    lastError: null,
    updatedAt: new Date(),
  };
  await db.insert(pushSubscriptions).values({ endpoint: s.endpoint, ...values }).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
