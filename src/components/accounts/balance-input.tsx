"use client";

import { Diff } from "lucide-react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import type { AccountClass } from "@/lib/db/schema/enums";
import { flipTypedSign, minusMeaning } from "@/lib/finance/typed-balance";
import { parseMoneyToCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { LIABILITY_CLASSES } from "./labels";

/** A balance typed by hand, with a button for its sign (a phone's number keypad may have no minus) and what a minus means. */
export function BalanceInput({
  id,
  value,
  onChange,
  accountClass,
  currency,
  placeholder,
  autoFocus,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  accountClass: AccountClass;
  currency?: string;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  // A half-typed amount ("-", "1,") isn't called wrong yet.
  const unread = /\d[.,'\s]*\d/.test(value) && parseMoneyToCents(value) === null;
  const hint = unread ? "That can't be read as an amount. Write it like 1234.56." : minusMeaning(value, accountClass, currency) ?? (LIABILITY_CLASSES.has(accountClass) ? "What’s owed is positive, a credit balance negative." : null);
  return (
    <>
      <InputGroup>
        <InputGroupInput
          id={id}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="num"
          autoFocus={autoFocus}
          aria-invalid={unread || undefined}
          aria-describedby={`${id}-hint`}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            className="h-7 w-9"
            // Keeps the box focused, so a phone keypad stays open.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChange(flipTypedSign(value))}
            aria-label="Switch between plus and minus"
            title="Switch between plus and minus"
          >
            <Diff />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <p id={`${id}-hint`} aria-live="polite" className={cn("text-xs empty:hidden", unread ? "text-destructive" : "text-muted-foreground")}>
        {hint}
      </p>
    </>
  );
}
