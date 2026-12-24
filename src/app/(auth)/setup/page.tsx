import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SetupForm } from "@/components/auth/setup-form";
import { hasAnyUser } from "@/lib/data/setup";

export const metadata: Metadata = { title: "Set up" };
export const dynamic = "force-dynamic";

/** First-run only: creates the household and its owner. Disabled once any user exists. */
export default async function SetupPage() {
  if (await hasAnyUser()) redirect("/login");
  return <SetupForm />;
}
