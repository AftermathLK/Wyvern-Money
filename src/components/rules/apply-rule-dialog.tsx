"use client";

import { Play } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { applyRuleAction, previewRuleAction, type RulePreview } from "@/lib/actions/rules";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { RulesPageData } from "@/lib/data/rules";
import { RulePreviewPanel } from "./rule-preview";

type Rule = RulesPageData["rules"][number];

/** "Run retroactively": preview what a saved rule would change, then apply it to existing rows. */
export function ApplyRuleDialog({
  rule,
  data,
  currency,
  onOpenChange,
}: {
  rule: Rule | null;
  data: RulesPageData;
  currency: string;
  onOpenChange: (o: boolean) => void;
}) {
  const [state, setState] = useState<{ ruleId: string | null; preview: RulePreview | null; error: string | null }>({ ruleId: null, preview: null, error: null });
  const [includeEdited, setIncludeEdited] = useState(false);
  const [running, startRun] = useTransition();

  // A different rule opened: forget the previous preview (adjusting state during render).
  if (rule && state.ruleId !== rule.id) {
    setState({ ruleId: rule.id, preview: null, error: null });
    setIncludeEdited(false);
  }

  useEffect(() => {
    if (!rule) return;
    let cancelled = false;
    callAction(() => previewRuleAction({ id: rule.id, scope: rule.scope, conditions: rule.conditions, actions: rule.actions }), NO_ANSWER_READ).then((res) => {
      if (cancelled) return;
      setState({ ruleId: rule.id, preview: res.ok ? res.data : null, error: res.ok ? null : res.error });
    });
    return () => {
      cancelled = true;
    };
  }, [rule]);

  const p = state.preview;
  const total = p ? p.wouldChange + (includeEdited ? p.wouldChangeEdited : 0) : 0;

  function run() {
    if (!rule) return;
    startRun(async () => {
      const res = await callAction(() => applyRuleAction({ id: rule.id, includeEdited }));
      if (!res.ok) return void toast.error(res.error);
      const { updated, skippedEdited, capped } = res.data;
      toast.success(
        `Updated ${updated} transaction${updated === 1 ? "" : "s"}` +
          (skippedEdited ? `; left ${skippedEdited} hand-edited one${skippedEdited === 1 ? "" : "s"} alone` : "") +
          (capped ? ". Run it again for the rest." : "."),
      );
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={!!rule} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Run “{rule?.name}” on existing transactions</DialogTitle>
          <DialogDescription>
            Applies the rule’s actions to matching transactions you can edit.{" "}
            {rule?.actions.split
              ? "A split this rule made before is redone; one a person made stays as it is."
              : "Split transactions keep their split categories."}
          </DialogDescription>
        </DialogHeader>
        <RulePreviewPanel
          preview={p}
          error={state.error}
          loading={!p && !state.error}
          currency={currency}
          categoryLabels={data.categoryLabels}
          lookbackDays={data.lookbackDays}
        />
        {p && p.wouldChangeEdited > 0 && (
          <label className="flex items-start gap-2 text-xs">
            <Checkbox checked={includeEdited} onCheckedChange={(v) => setIncludeEdited(v === true)} className="mt-0.5" />
            <span>
              Also change the <span className="num">{p.wouldChangeEdited}</span> transaction{p.wouldChangeEdited === 1 ? "" : "s"} someone edited by hand
              <span className="block text-muted-foreground">Off by default — manual edits usually mean the rule shouldn’t apply.</span>
            </span>
          </label>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={run} disabled={running || !p || total === 0}>
            {running ? <Spinner /> : <Play />} {p ? `Update ${total}` : "Update"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
