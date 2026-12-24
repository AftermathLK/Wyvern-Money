"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { saveContributionSettingsAction } from "@/lib/actions/contributions";
import { callAction } from "@/lib/call-action";
import type { ContributionSettings, HsaCoverage } from "@/lib/finance/contributions";

export const COVERAGE_LABELS: Record<HsaCoverage, string> = { self: "Self-only", family: "Family" };

/** What decides a person's own limits: their age and what their HSA covers. */
export function ContributionSettingsDialog({ settings, onClose }: { settings: ContributionSettings; onClose: () => void }) {
  const [birthYear, setBirthYear] = useState(settings.birthYear === null ? "" : String(settings.birthYear));
  const [coverage, setCoverage] = useState<HsaCoverage | null>(settings.hsaCoverage);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save() {
    setError(null);
    const typed = birthYear.trim();
    if (typed && !/^\d{4}$/.test(typed)) return setError("Type the year you were born, like 1985.");
    startTransition(async () => {
      const res = await callAction(() => saveContributionSettingsAction({ birthYear: typed ? Number(typed) : null, hsaCoverage: coverage }));
      if (!res.ok) return setError(res.error);
      toast.success("Saved your limits.");
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">Your limits {pending && <Spinner className="size-3.5" />}</DialogTitle>
          <DialogDescription>Both are optional, and only you see them.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="birth-year">Birth year</Label>
            <Input id="birth-year" inputMode="numeric" maxLength={4} value={birthYear} onChange={(e) => setBirthYear(e.target.value)} className="num w-28" placeholder="1985" />
            <p className="text-xs text-muted-foreground">The limits rise at 50 for a 401(k) and at 55 for an HSA, by your age at the end of the year.</p>
          </div>
          <div className="grid gap-1.5">
            <span className="text-sm font-medium">HSA coverage</span>
            <ToggleGroup type="single" variant="outline" size="sm" value={coverage ?? ""} onValueChange={(v) => setCoverage((v || null) as HsaCoverage | null)} aria-label="HSA coverage">
              {(["self", "family"] as const).map((c) => (
                <ToggleGroupItem key={c} value={c} className="px-3 text-xs">
                  {COVERAGE_LABELS[c]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">Who your health plan covers: the HSA limit is higher for a family.</p>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Picks the HSA coverage in place, where its limit would show. */
export function CoverageQuestion({ settings }: { settings: ContributionSettings }) {
  const [pending, startTransition] = useTransition();
  const pick = (hsaCoverage: HsaCoverage) =>
    startTransition(async () => {
      const res = await callAction(() => saveContributionSettingsAction({ ...settings, hsaCoverage }));
      if (!res.ok) toast.error(res.error);
    });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-hairline px-3 py-2 text-sm">
      <span>Who does your health plan cover? It decides the HSA limit.</span>
      {(["self", "family"] as const).map((c) => (
        <Button key={c} variant="outline" size="sm" disabled={pending} onClick={() => pick(c)}>
          {COVERAGE_LABELS[c]}
        </Button>
      ))}
    </div>
  );
}
