import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/dal";
import { hasAnyUser } from "@/lib/data/setup";

export const dynamic = "force-dynamic";

export default async function Home() {
  if (await getAuth()) redirect("/overview");
  redirect((await hasAnyUser()) ? "/login" : "/setup");
}
