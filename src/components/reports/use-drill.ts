"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { setMonthAction } from "@/lib/actions/ui";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { ISOMonth } from "@/lib/dates";

/** Opens `href` (Transactions) on `month` of the global month picker. */
export function useDrill() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  function go(month: ISOMonth, href: string) {
    startTransition(async () => {
      const res = await callAction(() => setMonthAction(month), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      router.push(href);
    });
  }
  return { go, pending };
}
