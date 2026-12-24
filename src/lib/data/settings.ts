import "server-only";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import type { AuthContext } from "@/lib/auth/access";
import { identityHeaderProblem } from "@/lib/auth/proxy-header";
import { isTrustedProxyEnabled } from "@/lib/auth/trusted-proxy";
import { db } from "@/lib/db";
import { passkeys, sessions } from "@/lib/db/schema";
import { trustedProxyEnv } from "@/lib/env";

export interface PasskeyView {
  id: string;
  name: string;
  /** The address it works on. */
  rpId: string;
  backedUp: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** The caller's own passkeys, oldest first. Nobody sees another person's, whatever their role. */
export async function getPasskeys(auth: AuthContext): Promise<PasskeyView[]> {
  return db
    .select({
      id: passkeys.id,
      name: passkeys.name,
      rpId: passkeys.rpId,
      backedUp: passkeys.backedUp,
      createdAt: passkeys.createdAt,
      lastUsedAt: passkeys.lastUsedAt,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, auth.user.id))
    .orderBy(asc(passkeys.createdAt));
}

export interface SessionView {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  lastActiveAt: Date;
  current: boolean;
}

export async function getSecurityData(auth: AuthContext) {
  const rows = await db
    .select({
      id: sessions.id,
      userAgent: sessions.userAgent,
      ipAddress: sessions.ipAddress,
      createdAt: sessions.createdAt,
      lastActiveAt: sessions.lastActiveAt,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, auth.user.id), eq(sessions.mfaPending, false), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.lastActiveAt));
  const sessionViews: SessionView[] = rows.map((r) => ({ ...r, current: r.id === auth.sessionId }));
  const env = trustedProxyEnv();
  return {
    sessions: sessionViews,
    trustedProxy: {
      enabled: await isTrustedProxyEnabled(),
      secretConfigured: !!env.secret,
      header: env.header,
      headerProblem: identityHeaderProblem(env.header),
    },
  };
}
