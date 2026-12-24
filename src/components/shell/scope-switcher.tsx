"use client";

import { Layers, User, Users } from "lucide-react";
import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { setScopeAction } from "@/lib/actions/ui";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { SCOPE_LABELS, SCOPE_SHORT_LABELS, SCOPES, type Scope } from "@/lib/scope";
import { cn } from "@/lib/utils";

const ICONS = { all: Layers, family: Users, personal: User } as const;
const HELP: Record<Scope, string> = {
  all: "Everything you can access: your personal accounts plus shared household accounts.",
  family: "Only accounts shared with the household.",
  personal: "Only your own personal (unshared) accounts.",
};

/** Global Scope Switcher: All Accessible / Family-Shared / Personal Only (persisted in a cookie). */
export function ScopeSwitcher({ scope, className }: { scope: Scope; className?: string }) {
  const [optimistic, setOptimistic] = useOptimistic(scope);
  const [pending, startTransition] = useTransition();

  function change(value: string) {
    if (!value || value === optimistic) return;
    startTransition(async () => {
      setOptimistic(value as Scope);
      const res = await callAction(() => setScopeAction(value), NO_ANSWER_READ);
      if (!res.ok) toast.error(res.error);
    });
  }

  return (
    <ToggleGroup
      type="single"
      value={optimistic}
      onValueChange={change}
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Data scope"
      className={cn("bg-surface", pending && "opacity-80", className)}
    >
      {SCOPES.map((s) => {
        const Icon = ICONS[s];
        return (
          <Tooltip key={s}>
            <TooltipTrigger asChild>
              <ToggleGroupItem value={s} aria-label={SCOPE_LABELS[s]} className="gap-1.5 px-2.5 data-[state=on]:text-networth">
                <Icon className="size-3.5" />
                <span className="hidden xl:inline">{SCOPE_SHORT_LABELS[s]}</span>
              </ToggleGroupItem>
            </TooltipTrigger>
            <TooltipContent className="max-w-60">
              <div className="font-medium">{SCOPE_LABELS[s]}</div>
              <div className="opacity-80">{HELP[s]}</div>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </ToggleGroup>
  );
}
