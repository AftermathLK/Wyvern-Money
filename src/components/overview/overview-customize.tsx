"use client";

import { ArrowDown, ArrowUp, LayoutGrid } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { saveOverviewLayoutAction } from "@/lib/actions/ui";
import { callAction } from "@/lib/call-action";
import {
  DEFAULT_OVERVIEW_LAYOUT,
  isDefaultOverviewLayout,
  moveOverviewCard,
  OVERVIEW_CARD_LABELS,
  setOverviewCardShown,
  setOverviewCardWide,
  type OverviewLayout,
} from "@/lib/finance/overview-layout";
import { cn } from "@/lib/utils";

/** "Customize": which Overview cards show, their order and width. Saved for this person only, as they change. */
export function OverviewCustomize({ layout }: { layout: OverviewLayout }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(layout);
  const [pending, startTransition] = useTransition();

  function apply(next: OverviewLayout | null) {
    setDraft(next ?? structuredClone(DEFAULT_OVERVIEW_LAYOUT));
    startTransition(async () => {
      const res = await callAction(() => saveOverviewLayoutAction(next));
      if (!res.ok) toast.error(res.error);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) setDraft(layout);
        setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <LayoutGrid /> Customize
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Customize Overview</DialogTitle>
          <DialogDescription>
            Just for you: others keep their own. Wide cards take two of the three columns on a large screen; on a phone every card is full
            width.
          </DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-hairline rounded-md border border-hairline">
          {draft.order.map((id, i) => {
            const label = OVERVIEW_CARD_LABELS[id];
            const shown = !draft.hidden.includes(id);
            const wide = draft.wide.includes(id);
            return (
              <li key={id} className="flex items-center gap-2 px-2.5 py-2">
                <Switch checked={shown} onCheckedChange={(v) => apply(setOverviewCardShown(draft, id, v))} aria-label={`Show ${label}`} />
                <span className={cn("min-w-0 flex-1 truncate text-sm", !shown && "text-muted-foreground line-through")}>{label}</span>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={wide ? "wide" : "narrow"}
                  onValueChange={(v) => v && apply(setOverviewCardWide(draft, id, v === "wide"))}
                  aria-label={`${label} width`}
                  disabled={!shown}
                >
                  <ToggleGroupItem value="narrow" className="px-2 text-xs">
                    Narrow
                  </ToggleGroupItem>
                  <ToggleGroupItem value="wide" className="px-2 text-xs">
                    Wide
                  </ToggleGroupItem>
                </ToggleGroup>
                <Button size="icon-sm" variant="ghost" disabled={i === 0} onClick={() => apply(moveOverviewCard(draft, id, -1))} aria-label={`Move ${label} up`}>
                  <ArrowUp />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={i === draft.order.length - 1}
                  onClick={() => apply(moveOverviewCard(draft, id, 1))}
                  aria-label={`Move ${label} down`}
                >
                  <ArrowDown />
                </Button>
              </li>
            );
          })}
        </ul>
        <DialogFooter className="items-center sm:justify-between">
          <Button variant="ghost" size="sm" disabled={isDefaultOverviewLayout(draft)} onClick={() => apply(null)}>
            Reset to default
          </Button>
          <span className="flex items-center gap-2">
            {pending && <Spinner className="size-3.5 text-muted-foreground" />}
            <Button size="sm" onClick={() => setOpen(false)}>
              Done
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
