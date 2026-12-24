import { useTransition } from "react";
import { toast } from "sonner";
import { callAction } from "@/lib/call-action";

/** Runs a server action in a transition: its error as a toast, else the success text (or what says it) if given. */
export function useRunner() {
  const [pending, startTransition] = useTransition();
  function run(fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>, success?: string | (() => void)) {
    startTransition(async () => {
      const res = await callAction(fn);
      if (!res.ok) toast.error(res.error);
      else if (typeof success === "function") success();
      else if (success) toast.success(success);
    });
  }
  return { pending, run };
}
