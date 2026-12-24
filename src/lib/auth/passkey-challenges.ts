import "server-only";
import { cookies, headers } from "next/headers";
import { randomToken } from "@/lib/crypto";
import { CHALLENGE_TTL_MS, ChallengeStore, relyingParty, type PendingChallenge, type RelyingParty } from "./passkey-rules";
import { shouldUseSecureCookie } from "./session";

/** Names the browser's pending challenge; the challenge itself stays on the server. */
const COOKIE = "dm_webauthn";

// One store per process (kept across dev reloads like the db client).
const g = globalThis as typeof globalThis & { __dmPasskeyChallenges?: ChallengeStore };
const store = (g.__dmPasskeyChallenges ??= new ChallengeStore());

/** This request's relying party, or null where passkeys can't work (plain http, an IP address). */
export async function requestRelyingParty(): Promise<RelyingParty | null> {
  const h = await headers();
  const host = h.get("x-forwarded-host")?.split(",")[0]?.trim() || h.get("host");
  return relyingParty(h.get("origin"), host);
}

/** Keep a challenge for this browser for five minutes. */
export async function holdChallenge(pending: PendingChallenge): Promise<void> {
  const id = randomToken(24);
  store.put(id, pending);
  (await cookies()).set(COOKIE, id, {
    httpOnly: true,
    sameSite: "strict",
    secure: await shouldUseSecureCookie(),
    path: "/",
    maxAge: CHALLENGE_TTL_MS / 1000,
  });
}

/** This browser's pending challenge of that kind, used up whatever it is. */
export async function takeChallenge(kind: PendingChallenge["kind"]): Promise<PendingChallenge | null> {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  jar.set(COOKIE, "", { httpOnly: true, sameSite: "strict", path: "/", maxAge: 0 });
  return store.take(id, kind);
}
