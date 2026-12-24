import { Coins } from "lucide-react";
import Link from "next/link";
import { getHousehold, getScope, isAdmin, requireSession } from "@/lib/auth/dal";
import { getOtherCurrencyAccounts } from "@/lib/data/accounts";
import type { Scope } from "@/lib/scope";
import type { AccountClass } from "@/lib/db/schema";
import { formatCents } from "@/lib/money";

const SHOWN = 3;

/** On pages that add accounts up: which ones they leave out because they are in another currency. Nothing without one.
 * `scope`: for a page that doesn't follow the scope switcher. */
export async function OtherCurrencyNote({ only, scope: fixed }: { only?: readonly AccountClass[]; scope?: Scope }) {
  const auth = await requireSession();
  const [household, scope] = await Promise.all([getHousehold(auth.user.householdId), fixed ?? getScope()]);
  const list = await getOtherCurrencyAccounts(auth, scope, only);
  if (!list.length) return null;
  const more = list.length - SHOWN;
  return (
    <p className="mb-4 flex items-start gap-2.5 rounded-lg border border-hairline bg-card px-3 py-2 text-sm">
      <Coins className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0">
        Not in these totals:{" "}
        {list.slice(0, SHOWN).map((a, i) => (
          <span key={a.id}>
            {i > 0 && ", "}
            {a.name} (<span className="num">{formatCents(a.balanceCents, { currency: a.currency })}</span>)
          </span>
        ))}
        {more > 0 && ` and ${more} more`}.{" "}
        <span className="text-muted-foreground">
          Totals are in {household.baseCurrency}, and other currencies aren&apos;t converted.
          {isAdmin(auth) && (
            <>
              {" "}
              <Link href="/settings/household" className="underline underline-offset-2 hover:text-foreground">
                Household currency
              </Link>
            </>
          )}
        </span>
      </span>
    </p>
  );
}
