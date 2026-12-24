import "server-only";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { todayISO } from "@/lib/dates";
import { defaultTaxYear, parseTaxYear } from "@/lib/finance/tax";

export type TaxSearchParams = Promise<Record<string, string | string[] | undefined>>;

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/** The signed-in viewer, their scope, and the tax year from the address. */
export async function taxRequest(searchParams: TaxSearchParams) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const sp = await searchParams;
  const today = todayISO(household.timezone);
  return {
    auth,
    scope: await getScope(),
    today,
    currency: household.baseCurrency,
    year: parseTaxYear(one(sp.year), today),
    defaultYear: defaultTaxYear(today),
  };
}
