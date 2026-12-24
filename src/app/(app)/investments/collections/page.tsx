import type { Metadata } from "next";
import { CollectionsView } from "@/components/collections/collections-view";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { getCollections, scanOptions } from "@/lib/data/collections";
import { todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Collections · Investments" };

export default async function CollectionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const params = await searchParams;
  const today = todayISO(household.timezone);
  const [collections, scan] = await Promise.all([getCollections(auth, scope, today), scanOptions(auth.user.householdId)]);
  const asked = typeof params.c === "string" ? params.c : null;
  const selected = collections.find((c) => c.id === asked) ?? collections[0] ?? null;
  return <CollectionsView key={scope} scope={scope} collections={collections} selectedId={selected?.id ?? null} currency={household.baseCurrency} today={today} scan={scan} />;
}
