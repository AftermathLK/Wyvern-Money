"use client";

import { Check, ChevronDown, CircleAlert, CircleCheck, KeyRound, PlugZap, ShieldCheck, Sparkles, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { CategoryPicker } from "@/components/transactions/category-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { categorizeUnreviewedAction, reviewAiSuggestionsAction, saveAiSettingsAction, testAiConnectionAction } from "@/lib/actions/learning";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { AiSuggestionGroup, LearningPageData } from "@/lib/data/learning";
import { formatRelativeTime } from "@/lib/dates";
import { cn } from "@/lib/utils";

const PRESETS = [
  { label: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "" },
  { label: "Ollama", url: "http://192.168.1.10:11434/v1", model: "llama3.1:8b" },
  { label: "LM Studio", url: "http://192.168.1.10:1234/v1", model: "" },
];

export function AiView({ data, currency }: { data: LearningPageData; currency: string }) {
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <div className="grid content-start gap-6">
        <RunCard data={data} />
        <Suggestions data={data} currency={currency} />
      </div>
      <div className="grid content-start gap-6">{data.canEditAi ? <SettingsCard data={data} /> : <SettingsSummary data={data} />}</div>
    </div>
  );
}

function RunCard({ data }: { data: LearningPageData }) {
  const [running, startRun] = useTransition();
  const ai = data.ai;

  function run() {
    startRun(async () => {
      const res = await callAction(() => categorizeUnreviewedAction());
      if (!res.ok) return void toast.error(res.error);
      const { considered, categorized, transfers, errors } = res.data;
      if (errors.length && !categorized && !transfers) toast.error(`The model didn't answer: ${errors[0]}`);
      else
        toast.success(
          considered
            ? `Suggested categories for ${categorized} of ${considered} transaction${considered === 1 ? "" : "s"} — review them below.${transfers ? ` ${transfers} look like transfers; see Transfers.` : ""}`
            : "Nothing to categorize.",
        );
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="size-4" /> Categorize unreviewed
        </CardTitle>
        <CardDescription>
          Asks the model to suggest a category for transactions that rules and memory couldn’t place. Suggestions stay in review until someone
          approves them; approving teaches merchant memory, so the model isn’t needed for that merchant again.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={run} disabled={running || !ai.enabled || data.aiCandidates === 0}>
            {running ? <Spinner /> : <Sparkles />} {running ? "Asking the model…" : "Categorize unreviewed"}
          </Button>
          <span className="text-sm text-muted-foreground">
            <span className="num text-foreground">{data.aiCandidates}</span> uncategorized transaction{data.aiCandidates === 1 ? "" : "s"} you can edit
            {data.aiCandidates > data.aiMaxPerRun && <> · up to {data.aiMaxPerRun} per run</>}
          </span>
        </div>
        {!ai.enabled && <p className="text-xs text-muted-foreground">The AI categorizer is off{data.canEditAi ? " — set it up under AI endpoint." : ". An owner or admin can turn it on."}</p>}
        {ai.enabled && ai.endpointHost && (
          <p className="flex gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              Sends only each transaction’s bank wording (numbers of four digits or more taken out), direction and amount, plus your category names, to <span className="font-mono text-foreground">{ai.endpointHost}</span> —
              never account names or balances. The wording can name whoever was paid. Your personal accounts are included only when you press this button
              {ai.autoCategorize ? "; automatic runs after each sync cover shared accounts only." : "."}
            </span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Suggestions({ data, currency }: { data: LearningPageData; currency: string }) {
  const [pending, startTransition] = useTransition();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const groups = data.suggestions;
  const total = groups.reduce((n, g) => n + g.ids.length, 0);

  function review(g: AiSuggestionGroup | null, decision: "approve" | "reject", categoryId?: string) {
    const ids = g ? g.ids : groups.flatMap((x) => x.ids).slice(0, 1000);
    setBusyKey(g ? `${g.key}|${g.categoryId}` : "__all");
    startTransition(async () => {
      const res = await callAction(() => reviewAiSuggestionsAction({ ids, decision, categoryId }));
      setBusyKey(null);
      if (!res.ok) return void toast.error(res.error);
      const n = res.data.updated;
      toast.success(decision === "approve" ? `Approved ${n} — memory will handle ${g ? "this merchant" : "these merchants"} from now on.` : `Cleared ${n} suggestion${n === 1 ? "" : "s"}.`);
    });
  }

  return (
    <section aria-labelledby="ai-suggestions" className="grid gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="ai-suggestions" className="text-base font-semibold">
            Suggestions to review
          </h2>
          <p className="text-sm text-muted-foreground">
            {total ? (
              <>
                <span className="num">{total}</span> transaction{total === 1 ? "" : "s"} across <span className="num">{groups.length}</span> merchant
                {groups.length === 1 ? "" : "s"}, on accounts you can edit.
              </>
            ) : (
              "AI suggestions on accounts you can edit appear here."
            )}
          </p>
        </div>
        {groups.length > 1 && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => review(null, "approve")}>
            {busyKey === "__all" ? <Spinner /> : <Check />} Approve all
          </Button>
        )}
      </div>
      {!groups.length ? (
        <Empty className="border border-dashed border-hairline py-8">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CircleCheck />
            </EmptyMedia>
            <EmptyTitle>All caught up</EmptyTitle>
            <EmptyDescription>Nothing from the AI is waiting for review.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card className="gap-0 divide-y divide-hairline border-hairline py-0">
          {groups.map((g) => {
            const k = `${g.key}|${g.categoryId}`;
            const busy = busyKey === k;
            return (
              <div key={k} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium">{g.payee}</span>
                    <Badge variant="secondary" className="h-5 text-[11px] font-normal">
                      {g.ids.length}×
                    </Badge>
                    <Money cents={g.totalCents} currency={currency} tone="flow" className="text-xs" />
                  </div>
                  <p className="truncate font-mono text-[11px] text-muted-foreground" title={g.sampleDescriptions.join("\n")}>
                    {g.sampleDescriptions[0]}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <CategoryPicker
                    options={data.categoryOptions}
                    value={g.categoryId}
                    allowNone={false}
                    align="end"
                    onChange={(id) => id && review(g, "approve", id)}
                  >
                    <Button variant="outline" size="sm" className="max-w-48 justify-between font-normal" disabled={pending} aria-label="Change the suggested category and approve">
                      <Sparkles className="text-networth" />
                      <span className="truncate">{data.categoryLabels[g.categoryId] ?? "Category"}</span>
                      <ChevronDown className="opacity-50" />
                    </Button>
                  </CategoryPicker>
                  <Button size="icon-sm" variant="ghost" aria-label={`Approve ${g.payee}`} disabled={pending} onClick={() => review(g, "approve")}>
                    {busy ? <Spinner /> : <Check className="text-inflow" />}
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Reject ${g.payee}`} disabled={pending} onClick={() => review(g, "reject")}>
                    <X className="text-outflow" />
                  </Button>
                </div>
              </div>
            );
          })}
        </Card>
      )}
    </section>
  );
}

function TestStatus({ ai }: { ai: LearningPageData["ai"] }) {
  if (!ai.lastTestedAt) return <p className="text-xs text-muted-foreground">Not tested yet.</p>;
  return (
    <p className={cn("flex gap-1.5 text-xs", ai.lastTestOk ? "text-inflow" : "text-outflow")}>
      {ai.lastTestOk ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0" />}
      <span>
        <span className="break-words">{ai.lastTestMessage}</span>
        <span className="text-muted-foreground"> · {formatRelativeTime(ai.lastTestedAt)}</span>
      </span>
    </p>
  );
}

function SettingsSummary({ data }: { data: LearningPageData }) {
  const ai = data.ai;
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PlugZap className="size-4" /> AI endpoint
        </CardTitle>
        <CardDescription>Set up by an owner or admin.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">Status</span>
          <span>{ai.enabled ? "On" : "Off"}</span>
        </div>
        {ai.endpointHost && (
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">Sends to</span>
            <span className="truncate font-mono text-xs">{ai.endpointHost}</span>
          </div>
        )}
        {ai.model && (
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">Model</span>
            <span className="truncate font-mono text-xs">{ai.model}</span>
          </div>
        )}
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">After each sync</span>
          <span>{ai.autoCategorize ? "Shared accounts" : "Off"}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">Card photos</span>
          <span>{ai.identifyCards ? "Read on request" : "Off"}</span>
        </div>
      </CardContent>
    </Card>
  );
}

function SettingsCard({ data }: { data: LearningPageData }) {
  const ai = data.ai;
  const [form, setForm] = useState({
    enabled: ai.enabled,
    baseUrl: ai.baseUrl,
    model: ai.model,
    temperature: ai.temperature,
    maxBatchSize: String(ai.maxBatchSize),
    autoCategorize: ai.autoCategorize,
    identifyCards: ai.identifyCards,
  });
  const [apiKey, setApiKey] = useState<string | undefined>(undefined);
  const [saving, startSave] = useTransition();
  const [testing, startTest] = useTransition();
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const dirty =
    apiKey !== undefined ||
    form.enabled !== ai.enabled ||
    form.baseUrl !== ai.baseUrl ||
    form.model !== ai.model ||
    Number(form.temperature) !== Number(ai.temperature) ||
    Number(form.maxBatchSize) !== ai.maxBatchSize ||
    form.autoCategorize !== ai.autoCategorize ||
    form.identifyCards !== ai.identifyCards;

  async function persist(): Promise<boolean> {
    const temperature = Number(form.temperature);
    const maxBatchSize = Number(form.maxBatchSize);
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      toast.error("Temperature must be between 0 and 2.");
      return false;
    }
    if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1 || maxBatchSize > 100) {
      toast.error("Batch size must be a whole number from 1 to 100.");
      return false;
    }
    const res = await callAction(() => saveAiSettingsAction({
      enabled: form.enabled,
      baseUrl: form.baseUrl.trim(),
      model: form.model.trim(),
      temperature,
      maxBatchSize,
      autoCategorize: form.autoCategorize,
      identifyCards: form.identifyCards,
      apiKey,
    }));
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    setApiKey(undefined);
    return true;
  }

  function save() {
    startSave(async () => {
      if (await persist()) toast.success("AI settings saved.");
    });
  }

  function test() {
    startTest(async () => {
      if (dirty && !(await persist())) return;
      const res = await callAction(() => testAiConnectionAction(), NO_ANSWER_READ);
      if (!res.ok) toast.error(res.error);
      else if (res.data.ok) toast.success("Connection works.");
      else toast.error(res.data.message);
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PlugZap className="size-4" /> AI endpoint
        </CardTitle>
        <CardDescription>Any OpenAI-compatible chat API: OpenAI, OpenRouter, or a local model in Ollama or LM Studio.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <label className="flex items-center justify-between gap-4 text-sm">
          Enable the AI categorizer
          <Switch checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
        </label>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-url">Base URL</Label>
          <Input id="ai-url" value={form.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} placeholder="https://api.openai.com/v1" className="font-mono text-xs" />
          <div className="flex flex-wrap gap-1">
            {PRESETS.map((p) => (
              <Button
                key={p.label}
                type="button"
                size="xs"
                variant="ghost"
                className="text-muted-foreground"
                onClick={() => setForm((f) => ({ ...f, baseUrl: p.url, model: f.model || p.model }))}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">For a local server, replace the example address with your machine’s. The URL ends in /v1.</p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-model">Model</Label>
          <Input id="ai-model" value={form.model} onChange={(e) => set("model", e.target.value)} placeholder="gpt-4o-mini" className="font-mono text-xs" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-key" className="flex items-center gap-1.5">
            <KeyRound className="size-3.5" /> API key
          </Label>
          <Input
            id="ai-key"
            type="password"
            autoComplete="off"
            value={apiKey ?? ""}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={ai.hasKey ? `Saved (${ai.keyHint}) — type to replace` : "Not needed for most local servers"}
          />
          {ai.hasKey && apiKey === undefined && (
            <Button type="button" size="xs" variant="ghost" className="justify-self-start text-muted-foreground" onClick={() => setApiKey("")}>
              Remove saved key
            </Button>
          )}
          {apiKey === "" && ai.hasKey && <p className="text-[11px] text-outflow">The saved key will be removed when you save.</p>}
          {ai.hasKey && apiKey === undefined && form.baseUrl.trim() !== "" && form.baseUrl.trim() !== ai.baseUrl && (
            <p className="text-[11px] text-outflow">A new address needs the key typed again (or remove the saved one).</p>
          )}
          <p className="text-[11px] text-muted-foreground">Stored encrypted on the server; it’s never sent back to the browser.</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="ai-temp">Temperature</Label>
            <Input id="ai-temp" inputMode="decimal" value={form.temperature} onChange={(e) => set("temperature", e.target.value)} className="num" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ai-batch">Per request</Label>
            <Input id="ai-batch" inputMode="numeric" value={form.maxBatchSize} onChange={(e) => set("maxBatchSize", e.target.value)} className="num" />
          </div>
        </div>
        <label className="flex items-start justify-between gap-4 text-sm">
          <span>
            Run after each sync
            <span className="block text-xs text-muted-foreground">New, unmatched transactions on shared accounts only. Personal accounts stay with their owner.</span>
          </span>
          <Switch checked={form.autoCategorize} onCheckedChange={(v) => set("autoCategorize", v)} />
        </label>
        <label className="flex items-start justify-between gap-4 text-sm">
          <span>
            Identify cards from photos
            <span className="block text-xs text-muted-foreground">
              On Collections, <b>Ask the AI</b> beside a card’s photo sends that photo to read its name and number. Only the photo goes, shrunk and without
              location data; the person picks the card from the catalog. Needs a model that reads images.
            </span>
          </span>
          <Switch checked={form.identifyCards} onCheckedChange={(v) => set("identifyCards", v)} aria-label="Identify cards from photos" />
        </label>
        <TestStatus ai={ai} />
      </CardContent>
      <CardFooter className="justify-end gap-2 border-t border-hairline pt-4">
        <Button variant="outline" size="sm" onClick={test} disabled={testing || saving || !form.baseUrl.trim() || !form.model.trim()}>
          {testing ? <Spinner /> : <PlugZap />} {dirty ? "Save & test" : "Test connection"}
        </Button>
        <Button size="sm" onClick={save} disabled={saving || testing || !dirty}>
          {saving && <Spinner />} Save
        </Button>
      </CardFooter>
    </Card>
  );
}
