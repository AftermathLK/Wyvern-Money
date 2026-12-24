import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TwoFactorForm } from "@/components/auth/two-factor-form";
import { isSafeRedirect } from "@/lib/auth/constants";
import { getAuth, getPendingMfaSession } from "@/lib/auth/dal";

export const metadata: Metadata = { title: "Two-factor verification" };

export default async function TwoFactorPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" && isSafeRedirect(sp.next) ? sp.next : undefined;
  if (await getAuth()) redirect(next ?? "/overview");
  const pending = await getPendingMfaSession();
  if (!pending) redirect("/login");
  return <TwoFactorForm next={next} email={pending.user.email} />;
}
