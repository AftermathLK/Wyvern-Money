import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";
import { isSafeRedirect } from "@/lib/auth/constants";
import { getAuth, getPendingMfaSession } from "@/lib/auth/dal";
import { hasAnyUser, isDemoOnlyServer } from "@/lib/data/setup";
import { DEMO_PASSWORD, DEMO_USERS } from "@/lib/demo/constants";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" && isSafeRedirect(sp.next) ? sp.next : undefined;
  if (await getAuth()) redirect(next ?? "/overview");
  if (await getPendingMfaSession()) redirect(`/login/2fa${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  if (!(await hasAnyUser())) redirect("/setup");
  const demo = (await isDemoOnlyServer())
    ? { password: DEMO_PASSWORD, users: Object.values(DEMO_USERS).map((u) => ({ email: u.email, name: u.displayName })) }
    : null;
  const notice = sp.restored === "1" ? "The household was restored from a backup. Sign in with the password you had when it was made." : undefined;
  return <LoginForm next={next} notice={notice} demo={demo} />;
}
