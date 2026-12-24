"use client";

import { ChevronDown, Info } from "lucide-react";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import type { z } from "zod";
import { CategoryPicker } from "@/components/transactions/category-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { applyRuleAction, previewRuleAction, saveRuleAction, type RulePreview } from "@/lib/actions/rules";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { RulesPageData } from "@/lib/data/rules";
import type { RuleActions, RuleConditions } from "@/lib/db/schema/types";
import { OP_LABEL, ruleActionsSchema, ruleConditionsSchema } from "@/lib/finance/rules";
import { formatBpsPercent, parsePercentBps } from "@/lib/finance/rule-split";
import { centsToDecimalString, parseMoneyToCents } from "@/lib/money";
import { plainIssue } from "@/lib/plain-issue";
import { useSaveOnce } from "@/lib/use-save-once";
import { cn } from "@/lib/utils";
import { RulePreviewPanel } from "./rule-preview";
import { EMPTY_SPLIT, RuleSplitEditor, type SplitForm } from "./rule-split-editor";

type Rule = RulesPageData["rules"][number];
type Tri = "keep" | "yes" | "no";

interface Form {
  name: string;
  scope: "family" | "personal";
  isEnabled: boolean;
  stopProcessing: boolean;
  payeeOp: NonNullable<RuleConditions["payee"]>["op"];
  payeeValue: string;
  caseSensitive: boolean;
  direction: "any" | "inflow" | "outflow";
  amountMin: string;
  amountMax: string;
  accountIds: string[];
  /** One category, or a split between several. */
  categoryMode: "one" | "split";
  categoryId: string | null;
  split: SplitForm;
  setPayee: string;
  transfer: Tri;
  excluded: Tri;
  tags: string;
  markReviewed: boolean;
}

const tri = (v: boolean | undefined): Tri => (v === undefined ? "keep" : v ? "yes" : "no");
const fromTri = (v: Tri) => (v === "keep" ? undefined : v === "yes");

function initialForm(rule: Rule | null, defaults?: Partial<Form>): Form {
  const c = rule?.conditions ?? {};
  const a = rule?.actions ?? {};
  return {
    name: rule?.name ?? "",
    scope: rule?.scope ?? "family",
    isEnabled: rule?.isEnabled ?? true,
    stopProcessing: rule?.stopProcessing ?? true,
    payeeOp: c.payee?.op ?? "contains",
    payeeValue: c.payee?.value ?? "",
    caseSensitive: !!c.payee?.caseSensitive,
    direction: c.direction ?? "any",
    amountMin: c.amountMinCents != null ? centsToDecimalString(c.amountMinCents) : "",
    amountMax: c.amountMaxCents != null ? centsToDecimalString(c.amountMaxCents) : "",
    accountIds: c.accountIds ?? [],
    categoryMode: a.split ? "split" : "one",
    categoryId: a.setCategoryId ?? null,
    split: !a.split
      ? EMPTY_SPLIT
      : a.split.mode === "percent"
        ? { mode: "percent", parts: a.split.parts.map((p) => ({ categoryId: p.categoryId, value: formatBpsPercent(p.bps).replace("%", "") })), restCategoryId: null }
        : {
            mode: "fixed",
            parts: a.split.parts.map((p) => ({ categoryId: p.categoryId, value: centsToDecimalString(p.cents) })),
            restCategoryId: a.split.restCategoryId,
          },
    setPayee: a.setPayee ?? "",
    transfer: tri(a.setTransfer),
    excluded: tri(a.setExcluded),
    tags: (a.addTags ?? []).join(", "),
    markReviewed: !!a.markReviewed,
    ...defaults,
  };
}

/** Form → rule JSON. Returns a message instead when an amount can't be read. */
function toRule(f: Form): { conditions: RuleConditions; actions: RuleActions } | string {
  const conditions: RuleConditions = {};
  if (f.payeeValue.trim()) conditions.payee = { op: f.payeeOp, value: f.payeeValue.trim(), ...(f.caseSensitive ? { caseSensitive: true } : {}) };
  if (f.direction !== "any") conditions.direction = f.direction;
  for (const [key, raw] of [
    ["amountMinCents", f.amountMin],
    ["amountMaxCents", f.amountMax],
  ] as const) {
    if (!raw.trim()) continue;
    const cents = parseMoneyToCents(raw);
    if (cents === null) return "Amounts must be plain numbers like 25 or 25.00.";
    conditions[key] = Math.abs(cents);
  }
  if (f.accountIds.length) conditions.accountIds = f.accountIds;
  const actions: RuleActions = {};
  if (f.categoryMode === "one" && f.categoryId) actions.setCategoryId = f.categoryId;
  if (f.categoryMode === "split") {
    // Empty categories stay "" so the shared schema names what's missing.
    if (f.split.mode === "percent") {
      const bps = f.split.parts.map((p) => parsePercentBps(p.value));
      if (bps.some((b) => b === null)) return "Percentages must be numbers above 0 and below 100, like 60 or 33.33.";
      actions.split = { mode: "percent", parts: f.split.parts.map((p, i) => ({ categoryId: p.categoryId ?? "", bps: bps[i]! })) };
    } else {
      const cents = f.split.parts.map((p) => parseMoneyToCents(p.value));
      if (cents.some((c) => c === null || c <= 0)) return "Split amounts must be plain numbers above 0, like 20 or 20.00.";
      actions.split = { mode: "fixed", parts: f.split.parts.map((p, i) => ({ categoryId: p.categoryId ?? "", cents: cents[i]! })), restCategoryId: f.split.restCategoryId ?? "" };
    }
  }
  if (f.setPayee.trim()) actions.setPayee = f.setPayee.trim();
  const transfer = fromTri(f.transfer);
  if (transfer !== undefined) actions.setTransfer = transfer;
  const excluded = fromTri(f.excluded);
  if (excluded !== undefined) actions.setExcluded = excluded;
  const tags = f.tags
    .split(/[,\s]+/)
    .map((t) => t.replace(/^#/, "").trim().toLowerCase())
    .filter(Boolean);
  if (tags.length) actions.addTags = [...new Set(tags)];
  if (f.markReviewed) actions.markReviewed = true;
  return { conditions, actions };
}

function firstIssue(res: { success: boolean; error?: Pick<z.ZodError, "issues"> }) {
  return res.success ? null : (res.error?.issues[0] ? plainIssue(res.error.issues[0]) : "Check the rule.");
}

export function RuleDialog({
  open,
  onOpenChange,
  rule,
  data,
  currency,
  defaults,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** null = new rule */
  rule: Rule | null;
  data: RulesPageData;
  currency: string;
  /** Prefill for a new rule (e.g. "make a rule from this transaction"). */
  defaults?: Partial<Form>;
}) {
  const [form, setForm] = useState<Form>(() => initialForm(rule, defaults));
  const [applyExisting, setApplyExisting] = useState(false);
  const [preview, setPreview] = useState<{ result: RulePreview | null; error: string | null; loading: boolean }>({ result: null, error: null, loading: false });
  const [saving, startSave] = useTransition();
  const saveOnce = useSaveOnce();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const built = useMemo(() => toRule(form), [form]);
  const previewKey = JSON.stringify({ scope: form.scope, built });

  // Debounced live preview: validate locally, then ask the server (DAL-filtered) what matches.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const { scope, built } = JSON.parse(previewKey) as { scope: Form["scope"]; built: ReturnType<typeof toRule> };
      if (typeof built === "string") {
        setPreview({ result: null, error: built, loading: false });
        return;
      }
      const condIssue = firstIssue(ruleConditionsSchema.safeParse(built.conditions));
      if (condIssue) {
        setPreview({ result: null, error: condIssue === "Add at least one condition." ? null : condIssue, loading: false });
        return;
      }
      // Preview with a harmless action when none is chosen yet, so matches still show.
      const actions = ruleActionsSchema.safeParse(built.actions).success ? built.actions : { markReviewed: true };
      setPreview((p) => ({ ...p, loading: true }));
      const res = await callAction(() => previewRuleAction({ scope, conditions: built.conditions, actions }), NO_ANSWER_READ);
      if (cancelled) return;
      setPreview(res.ok ? { result: res.data, error: null, loading: false } : { result: null, error: res.error, loading: false });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [previewKey, open]);

  // Everyone sees a family rule, so it names only shared accounts. One it already has stays listed, whatever became of it.
  const had = new Set(rule?.conditions.accountIds ?? []);
  const accountOptions = data.accounts.filter((a) =>
    form.scope === "personal" ? a.mine && (!a.archived || had.has(a.id)) : (a.visibility === "shared" && !a.archived) || (rule?.scope === "family" && had.has(a.id)),
  );
  const categoryOptions = form.scope === "family" ? data.categoryOptions.filter((o) => o.scope === "family") : data.categoryOptions;

  function setScope(scope: Form["scope"]) {
    setForm((f) => {
      const next = { ...f, scope };
      const personal = (id: string | null) => !!id && data.categoryOptions.find((o) => o.id === id)?.scope === "personal";
      if (scope === "family" && personal(f.categoryId)) next.categoryId = null;
      if (scope === "family") {
        next.split = {
          ...f.split,
          parts: f.split.parts.map((p) => (personal(p.categoryId) ? { ...p, categoryId: null } : p)),
          restCategoryId: personal(f.split.restCategoryId) ? null : f.split.restCategoryId,
        };
      }
      next.accountIds = f.accountIds.filter((id) => {
        const a = data.accounts.find((x) => x.id === id);
        return scope === "personal" ? a?.mine : a?.visibility === "shared" || (rule?.scope === "family" && had.has(id));
      });
      return next;
    });
  }

  function toggleAccount(id: string, on: boolean) {
    set("accountIds", on ? [...form.accountIds, id] : form.accountIds.filter((x) => x !== id));
  }

  function save() {
    if (typeof built === "string") return toast.error(built);
    const issue =
      (!form.name.trim() && "Name the rule.") ||
      firstIssue(ruleConditionsSchema.safeParse(built.conditions)) ||
      firstIssue(ruleActionsSchema.safeParse(built.actions));
    if (issue) return toast.error(issue);
    startSave(async () => {
      const res = await saveOnce((saveId) => saveRuleAction({
        id: rule?.id,
        name: form.name.trim(),
        scope: form.scope,
        isEnabled: form.isEnabled,
        stopProcessing: form.stopProcessing,
        conditions: built.conditions,
        actions: built.actions,
      }, saveId));
      if (!res.ok) return void toast.error(res.error);
      if (applyExisting) {
        const run = await callAction(() => applyRuleAction({ id: res.data.id }));
        if (run.ok) toast.success(`Rule saved and applied to ${run.data.updated} transaction${run.data.updated === 1 ? "" : "s"}.`);
        else toast.error(`Rule saved, but applying it failed: ${run.error}`);
      } else toast.success(rule ? "Rule updated." : "Rule created.");
      onOpenChange(false);
    });
  }

  const categoryName = form.categoryId ? (data.categoryLabels[form.categoryId] ?? "Category") : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{rule ? "Edit rule" : "New rule"}</DialogTitle>
          <DialogDescription>Runs on every new transaction, before merchant memory and AI.</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="grid content-start gap-5">
            <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <div className="grid gap-1.5">
                <Label htmlFor="rule-name">Name</Label>
                <Input id="rule-name" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Streaming services" maxLength={80} />
              </div>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={form.scope}
                onValueChange={(v) => v && setScope(v as Form["scope"])}
                aria-label="Who the rule is for"
              >
                <ToggleGroupItem value="family">Family</ToggleGroupItem>
                <ToggleGroupItem value="personal">Personal</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <p className="-mt-3 flex gap-1.5 text-xs text-muted-foreground">
              <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
              {form.scope === "family"
                ? "Everyone in the household sees family rules, and they can only set family categories. " +
                  (rule?.scope === "family" && !rule.mine
                    ? `This one runs on shared accounts and on the private accounts of ${rule.author ?? "whoever wrote it"}. If you change what it does, switch it on or move it, it runs on your private accounts instead.`
                    : "They run on shared accounts and on your own private ones, never on another member's.")
                : "Only you see personal rules. They run only on accounts you own and can use your personal categories."}
            </p>

            <fieldset className="grid gap-3">
              <legend className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">When a transaction…</legend>
              <div className="grid gap-2 sm:grid-cols-[11rem_1fr]">
                <Select value={form.payeeOp} onValueChange={(v) => set("payeeOp", v as Form["payeeOp"])}>
                  <SelectTrigger size="sm" aria-label="Description match type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(OP_LABEL) as Form["payeeOp"][]).map((op) => (
                      <SelectItem key={op} value={op}>
                        description {OP_LABEL[op]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  aria-label="Text to match"
                  value={form.payeeValue}
                  onChange={(e) => set("payeeValue", e.target.value)}
                  placeholder={form.payeeOp === "regex" ? "e.g. ^(NETFLIX|HULU)" : "e.g. NETFLIX"}
                  className={cn("h-7", form.payeeOp === "regex" && "font-mono text-xs")}
                  maxLength={200}
                />
              </div>
              <label className="-mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox checked={form.caseSensitive} onCheckedChange={(v) => set("caseSensitive", v === true)} /> Match upper/lower case exactly
              </label>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={form.direction}
                  onValueChange={(v) => v && set("direction", v as Form["direction"])}
                  aria-label="Direction"
                >
                  <ToggleGroupItem value="any">In or out</ToggleGroupItem>
                  <ToggleGroupItem value="outflow">Money out</ToggleGroupItem>
                  <ToggleGroupItem value="inflow">Money in</ToggleGroupItem>
                </ToggleGroup>
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">Amount</span>
                  <Input aria-label="Minimum amount" inputMode="decimal" placeholder="min" value={form.amountMin} onChange={(e) => set("amountMin", e.target.value)} className="num h-7 w-20 text-right" />
                  <span className="text-muted-foreground">to</span>
                  <Input aria-label="Maximum amount" inputMode="decimal" placeholder="max" value={form.amountMax} onChange={(e) => set("amountMax", e.target.value)} className="num h-7 w-20 text-right" />
                </div>
              </div>
              <details className="group rounded-md border border-hairline" open={form.accountIds.length > 0 || undefined}>
                <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs">
                  <span>
                    On accounts: <span className="font-medium">{form.accountIds.length ? `${form.accountIds.length} selected` : rule?.elsewhere ? "accounts you can’t see" : "any account"}</span>
                  </span>
                  <ChevronDown className="size-3.5 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                </summary>
                <div className="grid max-h-44 gap-1.5 overflow-y-auto border-t border-hairline px-3 py-2 sm:grid-cols-2">
                  {accountOptions.map((a) => (
                    <label key={a.id} className="flex min-w-0 items-center gap-2 text-xs">
                      <Checkbox checked={form.accountIds.includes(a.id)} onCheckedChange={(v) => toggleAccount(a.id, v === true)} />
                      <span className="truncate">{a.name}</span>
                      {a.visibility === "personal" && <span className="text-[10px] text-muted-foreground">personal</span>}
                    </label>
                  ))}
                  {!accountOptions.length && <p className="text-xs text-muted-foreground">{form.scope === "personal" ? "No accounts you own yet." : "No shared accounts yet."}</p>}
                </div>
                {rule?.elsewhere && (
                  <p className="border-t border-hairline px-3 py-2 text-[11px] text-muted-foreground">Also limited to accounts you can’t see: that stays as it is.</p>
                )}
              </details>
            </fieldset>

            <fieldset className="grid gap-3">
              <legend className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">…then</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="grid gap-1.5 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label className="text-xs text-muted-foreground">Set category</Label>
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      size="sm"
                      value={form.categoryMode}
                      onValueChange={(v) => v && set("categoryMode", v as Form["categoryMode"])}
                      aria-label="One category or a split"
                    >
                      <ToggleGroupItem value="one">One category</ToggleGroupItem>
                      <ToggleGroupItem value="split">Split it</ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                  {form.categoryMode === "one" ? (
                    <CategoryPicker options={categoryOptions} value={form.categoryId} onChange={(id) => set("categoryId", id)} noneLabel="Don't change">
                      <Button variant="outline" size="sm" className="justify-between font-normal">
                        <span className={cn("truncate", !categoryName && "text-muted-foreground")}>{categoryName ?? "Don't change"}</span>
                        <ChevronDown className="opacity-50" />
                      </Button>
                    </CategoryPicker>
                  ) : (
                    <RuleSplitEditor value={form.split} onChange={(v) => set("split", v)} options={categoryOptions} labels={data.categoryLabels} currency={currency} />
                  )}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-payee" className="text-xs text-muted-foreground">
                    Rename payee to
                  </Label>
                  <Input id="rule-payee" value={form.setPayee} onChange={(e) => set("setPayee", e.target.value)} placeholder="Don't change" className="h-7" maxLength={120} />
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs text-muted-foreground">Transfer</Label>
                  <Select value={form.transfer} onValueChange={(v) => set("transfer", v as Tri)}>
                    <SelectTrigger size="sm" className="w-full" aria-label="Transfer">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="keep">Don’t change</SelectItem>
                      <SelectItem value="yes">Mark as transfer</SelectItem>
                      <SelectItem value="no">Not a transfer</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs text-muted-foreground">Budget &amp; reports</Label>
                  <Select value={form.excluded} onValueChange={(v) => set("excluded", v as Tri)}>
                    <SelectTrigger size="sm" className="w-full" aria-label="Exclude from totals">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="keep">Don’t change</SelectItem>
                      <SelectItem value="yes">Exclude from totals</SelectItem>
                      <SelectItem value="no">Include in totals</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-tags" className="text-xs text-muted-foreground">
                    Add tags
                  </Label>
                  <Input id="rule-tags" value={form.tags} onChange={(e) => set("tags", e.target.value)} placeholder="e.g. subscriptions" className="h-7" />
                </div>
                <label className="flex items-center gap-2 self-end pb-1 text-xs">
                  <Checkbox checked={form.markReviewed} onCheckedChange={(v) => set("markReviewed", v === true)} /> Mark as reviewed
                </label>
              </div>
            </fieldset>

            <Separator />

            <div className="grid gap-3 text-sm">
              <label className="flex items-start justify-between gap-4">
                <span>
                  Stop here
                  <span className="block text-xs text-muted-foreground">Later rules don’t run on a transaction this rule matched.</span>
                </span>
                <Switch checked={form.stopProcessing} onCheckedChange={(v) => set("stopProcessing", v)} />
              </label>
              <label className="flex items-start justify-between gap-4">
                <span>
                  Enabled
                  <span className="block text-xs text-muted-foreground">Off keeps the rule without running it.</span>
                </span>
                <Switch checked={form.isEnabled} onCheckedChange={(v) => set("isEnabled", v)} />
              </label>
            </div>
          </div>

          <div className="rounded-lg border border-hairline p-3 lg:sticky lg:top-0 lg:self-start">
            <RulePreviewPanel
              preview={preview.result}
              error={preview.error}
              loading={preview.loading}
              currency={currency}
              categoryLabels={data.categoryLabels}
              lookbackDays={data.lookbackDays}
            />
          </div>
        </div>

        <DialogFooter className="items-center gap-3 sm:justify-between">
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={applyExisting} onCheckedChange={(v) => setApplyExisting(v === true)} />
            Also run on existing transactions
            {preview.result && <span className="num text-muted-foreground">({preview.result.wouldChange} would change)</span>}
          </label>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving && <Spinner />} {rule ? "Save rule" : "Create rule"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
