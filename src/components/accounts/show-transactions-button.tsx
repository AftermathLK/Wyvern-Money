"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { setMonthAction } from "@/lib/actions/ui";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { ISOMonth } from "@/lib/dates";

/** Opens Transactions on `month` (the global month picker) filtered to one account. */
export function ShowTransactionsButton({ accountId, month, label = "Show transactions" }: { accountId: string; month: ISOMonth; label?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const res = await callAction(() => setMonthAction(month), NO_ANSWER_READ);
          if (!res.ok) return void toast.error(res.error);
          router.push(`/transactions?account=${accountId}`);
        })
      }
    >
      {label}
    </Button>
  );
}
