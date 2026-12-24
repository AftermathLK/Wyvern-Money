"use client";

import { Play } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { runJobNowAction } from "@/lib/actions/system";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";

export function RunJobButton({ name, label }: { name: string; label: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={pending}
      aria-label={`Run ${label} now`}
      onClick={() =>
        start(async () => {
          const res = await callAction(() => runJobNowAction(name), NO_ANSWER_READ);
          if (!res.ok) toast.error(res.error);
          else if (res.data.ok) toast.success(`${label}: ${res.data.summary ?? "done"}`);
          else toast.error(`${label} failed: ${res.data.error}`);
        })
      }
    >
      {pending ? <Spinner /> : <Play />} Run now
    </Button>
  );
}
