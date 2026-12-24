"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { centsToDecimalString, formatCents, parseMoneyToCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * Inline money input for a budget target: shows the formatted amount, edits as a plain decimal,
 * commits on Enter/blur, cancels on Escape. Parsing here is only for the optimistic display —
 * the server action parses again and is authoritative.
 */
export function BudgetTargetInput({
  cents,
  currency,
  onCommit,
  disabled,
  label,
  className,
}: {
  cents: number;
  currency: string;
  onCommit: (amount: string, optimisticCents: number) => void;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const cancelled = useRef(false);

  function start() {
    cancelled.current = false;
    setInvalid(false);
    setDraft(cents === 0 ? "" : centsToDecimalString(cents).replace(/\.00$/, ""));
    setEditing(true);
  }

  function commit() {
    if (cancelled.current) {
      setInvalid(false);
      setEditing(false);
      return;
    }
    const trimmed = draft.trim();
    const parsed = trimmed === "" ? 0 : parseMoneyToCents(trimmed);
    if (parsed === null || parsed < 0) {
      setInvalid(true);
      toast.error(parsed === null ? "Type an amount like 250 or 1234.50." : "A target can't be below zero.");
      return;
    }
    setEditing(false);
    if (parsed !== cents) onCommit(trimmed, parsed);
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      value={editing ? draft : cents === 0 ? "" : formatCents(cents, { currency })}
      placeholder={editing ? "0" : formatCents(0, { currency, hideCents: true })}
      onFocus={start}
      onChange={(e) => {
        setDraft(e.target.value);
        setInvalid(false);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={cn(
        "num h-8 w-full rounded-md border border-transparent bg-transparent px-2 text-right text-sm transition-colors outline-none",
        "hover:border-input focus:border-ring focus:bg-background focus:ring-[3px] focus:ring-ring/30",
        "placeholder:text-muted-foreground/60 disabled:cursor-not-allowed disabled:opacity-60",
        invalid && "border-destructive focus:border-destructive focus:ring-destructive/20",
        className,
      )}
    />
  );
}
