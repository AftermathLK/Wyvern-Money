"use client";

import { Coins } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { setHouseholdCurrencyAction } from "@/lib/actions/household";
import { callAction } from "@/lib/call-action";
import { HOUSEHOLD_CURRENCIES, type HouseholdCurrency } from "@/lib/currencies";

/** The currency the household's totals are in. */
export function CurrencyCard({ currency, canEdit }: { currency: string; canEdit: boolean }) {
  const [value, setValue] = useState(currency);
  const [pending, startTransition] = useTransition();
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Coins className="size-4" /> Currency
        </CardTitle>
        <CardDescription>
          What net worth, budgets and reports are added up in. A bank account in another currency stays out of them, since nothing is converted;
          accounts you keep by hand follow this setting.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Select value={value} onValueChange={setValue} disabled={!canEdit || pending}>
          <SelectTrigger className="w-32" aria-label="Household currency">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[...new Set([...HOUSEHOLD_CURRENCIES, currency])].map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {value !== currency && (
          <p className="mt-2 text-xs text-muted-foreground" role="status">
            Amounts stay as they are: 100 {currency} on an account you keep by hand, a budget or a goal reads 100 {value}.
          </p>
        )}
      </CardContent>
      {canEdit && (
        <CardFooter className="border-t border-hairline pt-4">
          <Button
            size="sm"
            disabled={pending || value === currency}
            onClick={() =>
              startTransition(async () => {
                const res = await callAction(() => setHouseholdCurrencyAction({ currency: value as HouseholdCurrency }));
                if (!res.ok) return void toast.error(res.error);
                toast.success(`Totals are in ${value} now.`);
              })
            }
          >
            {pending && <Spinner />} Save
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
