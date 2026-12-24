"use client";

import { ArrowLeftRight, ArrowRight, Check, CreditCard, Link2, ShieldCheck, Sparkles, Unlink, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { LinkTransferDialog } from "@/components/transfers/link-transfer-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  dismissTransferSuggestionAction,
  linkAiMatchesAction,
  linkTransfersAction,
  markAsTransfersAction,
  matchTransfersNowAction,
  restoreTransferSuggestionAction,
  reviewTransfersWithAiAction,
  unlinkTransferAction,
  updateTransferSettingsAction,
} from "@/lib/actions/transfers";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { PairView, SingleView, TransferRowView, TransfersPageData } from "@/lib/data/transfers";
import type { TransferVerdict } from "@/lib/db/schema";
import { dayLabel } from "@/lib/dates";
import { cn } from "@/lib/utils";

const WINDOW_CHOICES = [0, 1, 2, 3, 5, 7];
const SUGGEST_CHOICES = [5, 7, 10, 14, 21, 31];
const SHOW = 50;

const days = (n: number) => (n === 0 ? "the same day" : `${n} day${n === 1 ? "" : "s"}`);
const apart = (n: number) => (n === 0 ? "same day" : `${n} day${n === 1 ? "" : "s"} apart`);

export function TransfersView({ data }: { data: TransfersPageData }) {
  return (
    <div className="grid gap-8">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <SettingsCard data={data} />
        <AiCard data={data} />
      </div>
      <PairSuggestions data={data} />
      <SingleSuggestions data={data} />
      <LinkedList data={data} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

function SettingsCard({ data }: { data: TransfersPageData }) {
  const s = data.settings;
  const [autoMatch, setAutoMatch] = useState(s.autoMatch);
  const [windowDays, setWindowDays] = useState(s.windowDays);
  const [suggestDays, setSuggestDays] = useState(s.suggestDays);
  const [aiAuto, setAiAuto] = useState(s.aiAuto);
  const [saving, startSave] = useTransition();
  const [matching, startMatch] = useTransition();
  const edit = data.canEditSettings;
  const dirty = autoMatch !== s.autoMatch || windowDays !== s.windowDays || suggestDays !== s.suggestDays || aiAuto !== s.aiAuto;

  function save() {
    startSave(async () => {
      const res = await callAction(() => updateTransferSettingsAction({ autoMatch, windowDays, suggestDays: Math.max(suggestDays, windowDays), aiAuto }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.matched ? `Saved — linked ${res.data.matched} more transfer pair${res.data.matched === 1 ? "" : "s"}.` : "Saved.");
    });
  }

  function matchNow() {
    startMatch(async () => {
      const res = await callAction(() => matchTransfersNowAction());
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.matched ? `Linked ${res.data.matched} transfer pair${res.data.matched === 1 ? "" : "s"}.` : "Nothing new to link.");
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ArrowLeftRight className="size-4" /> Matching
        </CardTitle>
        <CardDescription>
          A transfer is money moving between two of the household’s accounts — a card payment from checking and the payment received on the card, or
          savings to checking. Both sides are linked and left out of spending, income and budgets.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <label className="flex items-start gap-3">
          <Switch checked={autoMatch} onCheckedChange={setAutoMatch} disabled={!edit} className="mt-0.5" />
          <span className="grid gap-0.5">
            <span className="text-sm font-medium">Link transfers automatically</span>
            <span className="text-xs text-muted-foreground">
              After every sync and import: the same amount out of one account and into another. Pairs someone dismissed are never linked again.
            </span>
          </span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Link automatically when dated within</Label>
            <Select
              value={String(windowDays)}
              onValueChange={(v) => {
                const n = Number(v);
                setWindowDays(n);
                if (suggestDays < n) setSuggestDays(n);
              }}
              disabled={!edit || !autoMatch}
            >
              <SelectTrigger size="sm" className="w-full" aria-label="Link automatically when dated within">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WINDOW_CHOICES.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n === 0 ? "The same day only" : `${n} day${n === 1 ? "" : "s"}`}
                    {n === 3 && <span className="text-muted-foreground"> · default</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Suggest pairs up to</Label>
            <Select value={String(suggestDays)} onValueChange={(v) => setSuggestDays(Number(v))} disabled={!edit}>
              <SelectTrigger size="sm" className="w-full" aria-label="Suggest pairs up to">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SUGGEST_CHOICES.filter((n) => n >= windowDays).map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n} days apart
                    {n === 10 && <span className="text-muted-foreground"> · default</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <label className="flex items-start gap-3">
          <Switch checked={aiAuto} onCheckedChange={setAiAuto} disabled={!edit} className="mt-0.5" />
          <span className="grid gap-0.5">
            <span className="text-sm font-medium">Let the AI review new suggestions after each sync</span>
            <span className="text-xs text-muted-foreground">
              {data.aiReady
                ? "Shared accounts only. Its verdicts are shown as hints; nothing is linked until someone confirms."
                : "Needs the AI categorizer to be set up and on (Rules & Learning → AI categorizer)."}
            </span>
          </span>
        </label>
        {!edit && <p className="text-xs text-muted-foreground">Only an owner or admin can change these.</p>}
      </CardContent>
      {edit && (
        <CardFooter className="flex-wrap gap-2 border-t border-hairline pt-4">
          <Button size="sm" onClick={save} disabled={!dirty || saving}>
            {saving && <Spinner />} Save
          </Button>
          <Button size="sm" variant="outline" onClick={matchNow} disabled={matching}>
            {matching ? <Spinner /> : <Link2 />} Match all history now
          </Button>
          <span className="text-xs text-muted-foreground">
            Links within {days(s.windowDays)} across everything already here{!s.autoMatch && ", once"}.
          </span>
        </CardFooter>
      )}
    </Card>
  );
}

function AiCard({ data }: { data: TransfersPageData }) {
  const [running, startRun] = useTransition();
  const [linking, startLink] = useTransition();
  const aiMatches = data.pairs.filter((p) => p.verdict === "ai_match" && p.canLink).length;

  function run() {
    startRun(async () => {
      const res = await callAction(() => reviewTransfersWithAiAction(), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      const r = res.data;
      if (r.errors.length && !r.pairs && !r.singles) return void toast.error(`The model didn't answer: ${r.errors[0]}`);
      if (!r.pairs && !r.singles) return void toast.success("Nothing new for the AI to check.");
      toast.success(
        `Checked ${r.pairs} pair${r.pairs === 1 ? "" : "s"} and ${r.singles} single transaction${r.singles === 1 ? "" : "s"}: ${r.matched} likely pair${r.matched === 1 ? "" : "s"}, ${r.flagged} likely transfer${r.flagged === 1 ? "" : "s"}.`,
      );
    });
  }

  function linkAll() {
    startLink(async () => {
      const res = await callAction(() => linkAiMatchesAction());
      if (!res.ok) return void toast.error(res.error);
      const { linked, ambiguous } = res.data;
      toast.success(`Linked ${linked} pair${linked === 1 ? "" : "s"}.${ambiguous ? ` ${ambiguous} left for you: the AI matched a row twice.` : ""}`);
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="size-4" /> AI check
        </CardTitle>
        <CardDescription>The AI looks at suggestions it hasn’t seen and says which pairs are the same payment, and which lone rows are transfers.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={run} disabled={running || !data.aiReady}>
            {running ? <Spinner /> : <Sparkles />} {running ? "Asking the model…" : "Check with AI"}
          </Button>
          {aiMatches > 0 && (
            <Button size="sm" variant="outline" onClick={linkAll} disabled={linking}>
              {linking ? <Spinner /> : <Check />} Link {aiMatches} AI match{aiMatches === 1 ? "" : "es"}
            </Button>
          )}
        </div>
        {data.aiReady ? (
          <p className="flex gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              Sends each row’s bank wording (numbers of four digits or more taken out), direction, amount and account type (like “credit card”) — never
              account names or balances. The wording can name whoever was paid.
              Your personal accounts are included only when you press this button.
            </span>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">The AI categorizer is off. An owner or admin can set it up under AI categorizer.</p>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------------------------

function VerdictBadge({ verdict, pair }: { verdict: TransferVerdict | null; pair: boolean }) {
  if (verdict === "ai_match" || verdict === "ai_transfer")
    return (
      <Badge variant="secondary" className="gap-1 font-normal">
        <Sparkles className="size-3 text-networth" /> {pair ? "AI: same payment" : "AI: transfer"}
      </Badge>
    );
  if (verdict === "ai_no_match" || verdict === "ai_not_transfer")
    return (
      <Badge variant="outline" className="gap-1 font-normal text-muted-foreground">
        <Sparkles className="size-3" /> {pair ? "AI: probably unrelated" : "AI: probably not"}
      </Badge>
    );
  return null;
}

function Side({ t, align }: { t: TransferRowView; align?: "end" }) {
  return (
    <div className={cn("min-w-0", align === "end" && "sm:text-right")}>
      <div className="truncate text-sm font-medium">{t.accountName}</div>
      <div className="truncate text-xs text-muted-foreground">
        {dayLabel(t.date, true)} · {t.payee}
      </div>
      <div className="truncate font-mono text-[11px] text-muted-foreground">{t.description}</div>
    </div>
  );
}

function useDismiss() {
  const [, start] = useTransition();
  return (id: string, partnerId: string | null, message: string) =>
    start(async () => {
      const res = await callAction(() => dismissTransferSuggestionAction({ id, partnerId }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(message, {
        action: {
          label: "Undo",
          onClick: () => void callAction(() => restoreTransferSuggestionAction({ id, partnerId })).then((r) => !r.ok && toast.error(r.error)),
        },
      });
    });
}

function SectionHead({ id, title, children, action }: { id: string; title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
      {action}
    </div>
  );
}

function PairSuggestions({ data }: { data: TransfersPageData }) {
  const [shown, setShown] = useState(SHOW);
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const dismiss = useDismiss();
  const pairs = data.pairs;

  function link(p: PairView) {
    setBusy(p.out.id + p.in.id);
    start(async () => {
      const res = await callAction(() => linkTransfersAction({ a: p.out.id, b: p.in.id }));
      setBusy(null);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Linked as one transfer.");
    });
  }

  return (
    <section aria-labelledby="pair-suggestions" className="grid gap-3">
      <SectionHead id="pair-suggestions" title="Suggested pairs">
        {pairs.length ? (
          <>
            The same amount out of one account and into another, up to {data.settings.suggestDays} days apart, not linked yet.
            {pairs.length >= 200 && " Showing the newest 200."}
          </>
        ) : (
          "Nothing waiting — unlinked transfers that look like a pair show up here."
        )}
      </SectionHead>
      {pairs.length > 0 && (
        <Card className="gap-0 border-hairline py-0">
          <ul className="divide-y divide-hairline">
            {pairs.slice(0, shown).map((p) => {
              const key = p.out.id + p.in.id;
              return (
                <li key={key} className="grid gap-3 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <div className="grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                    <Side t={p.out} />
                    <ArrowRight className="hidden size-4 text-muted-foreground sm:block" aria-label="to" />
                    <Side t={p.in} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 md:justify-end">
                    <Money cents={p.in.amountCents} currency={p.in.currency} className="text-sm font-medium" />
                    <Badge variant="outline" className="num font-normal">
                      {apart(p.gap)}
                    </Badge>
                    <VerdictBadge verdict={p.verdict} pair />
                    <Button size="sm" variant="outline" disabled={!p.canLink || busy === key} onClick={() => link(p)} title={p.canLink ? undefined : "You need edit access to both accounts"}>
                      {busy === key ? <Spinner /> : <Link2 />} Link
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!p.canLink}
                      onClick={() => dismiss(p.out.id, p.in.id, "Won't suggest this pair again.")}
                      aria-label="Not a pair"
                    >
                      <X /> Not a pair
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          {pairs.length > shown && (
            <Button variant="ghost" size="sm" className="m-2 justify-self-center" onClick={() => setShown((n) => n + SHOW)}>
              Show more ({pairs.length - shown} left)
            </Button>
          )}
        </Card>
      )}
    </section>
  );
}

function SingleSuggestions({ data }: { data: TransfersPageData }) {
  const [shown, setShown] = useState(SHOW);
  const [showRejected, setShowRejected] = useState(false);
  const [linkId, setLinkId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const dismiss = useDismiss();
  const rejected = data.singles.filter((s) => s.verdict === "ai_not_transfer");
  const rows = showRejected ? data.singles : data.singles.filter((s) => s.verdict !== "ai_not_transfer");
  const confident = rows.filter((s) => s.canEdit && (s.liability || s.verdict === "ai_transfer") && s.verdict !== "ai_not_transfer");

  function mark(ids: string[], key: string) {
    setBusy(key);
    start(async () => {
      const res = await callAction(() => markAsTransfersAction({ ids }));
      setBusy(null);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Marked ${res.data.updated} as transfer${res.data.updated === 1 ? "" : "s"}.`);
    });
  }

  const row = (s: SingleView) => (
    <li key={s.id} className="grid gap-3 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
      <div className="flex min-w-0 items-start gap-3">
        <Side t={s} />
      </div>
      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        <Money cents={s.amountCents} tone="flow" currency={s.currency} className="text-sm font-medium" />
        {s.liability && (
          <Badge variant="secondary" className="gap-1 font-normal">
            <CreditCard className="size-3" /> Payment received
          </Badge>
        )}
        <VerdictBadge verdict={s.verdict} pair={false} />
        <Button size="sm" variant="outline" disabled={!s.canEdit} onClick={() => setLinkId(s.id)}>
          <Link2 /> Link…
        </Button>
        <Button size="sm" variant="outline" disabled={!s.canEdit || busy === s.id} onClick={() => mark([s.id], s.id)}>
          {busy === s.id ? <Spinner /> : <ArrowLeftRight />} Mark as transfer
        </Button>
        <Button size="sm" variant="ghost" disabled={!s.canEdit} onClick={() => dismiss(s.id, null, "Won't suggest this one again.")}>
          <X /> Not a transfer
        </Button>
      </div>
    </li>
  );

  return (
    <section aria-labelledby="single-suggestions" className="grid gap-3">
      <SectionHead
        id="single-suggestions"
        title="Look like transfers, but nothing to pair with"
        action={
          confident.length > 1 && (
            <Button size="sm" variant="outline" disabled={busy === "__all"} onClick={() => mark(confident.map((s) => s.id), "__all")}>
              {busy === "__all" ? <Spinner /> : <ArrowLeftRight />} Mark {confident.length} card payments as transfers
            </Button>
          )
        }
      >
        {data.singles.length ? (
          <>
            Card payments and transfers whose other side isn’t here — often an account Wyvern Money doesn’t track. Link one to its other side, or mark it as
            a transfer so it stops counting as income or spending.
          </>
        ) : (
          "Nothing here — rows that read like a card payment or transfer, with no other side to pair with, show up here."
        )}
      </SectionHead>
      {rows.length > 0 && (
        <Card className="gap-0 border-hairline py-0">
          <ul className="divide-y divide-hairline">{rows.slice(0, shown).map(row)}</ul>
          {rows.length > shown && (
            <Button variant="ghost" size="sm" className="m-2 justify-self-center" onClick={() => setShown((n) => n + SHOW)}>
              Show more ({rows.length - shown} left)
            </Button>
          )}
        </Card>
      )}
      {rejected.length > 0 && (
        <Button variant="link" size="sm" className="justify-self-start px-0 text-muted-foreground" onClick={() => setShowRejected((v) => !v)}>
          {showRejected ? "Hide" : "Show"} {rejected.length} the AI thinks aren’t transfers
        </Button>
      )}
      {linkId && <LinkTransferDialog transactionId={linkId} open onOpenChange={(o) => !o && setLinkId(null)} />}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Linked
// ---------------------------------------------------------------------------------------------

function LinkedList({ data }: { data: TransfersPageData }) {
  const [shown, setShown] = useState(20);
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();

  function unlink(id: string) {
    setBusy(id);
    start(async () => {
      const res = await callAction(() => unlinkTransferAction({ id }));
      setBusy(null);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Unlinked. This pair won't be linked automatically again.");
    });
  }

  return (
    <section aria-labelledby="linked-transfers" className="grid gap-3">
      <SectionHead id="linked-transfers" title="Linked transfers">
        {data.linkedTotal ? (
          <>
            <span className="num">{data.linkedTotal.toLocaleString("en-US")}</span> pair{data.linkedTotal === 1 ? "" : "s"} where you can see both sides
            {data.linkedTotal > data.linked.length && <>, newest {data.linked.length} below</>}.
          </>
        ) : (
          "None yet."
        )}
      </SectionHead>
      {data.linked.length === 0 ? (
        <Empty className="border border-dashed border-hairline py-8">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ArrowLeftRight />
            </EmptyMedia>
            <EmptyTitle>No linked transfers yet</EmptyTitle>
            <EmptyDescription>Link a suggested pair above, or use “Link to the other side…” on any transaction.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card className="gap-0 border-hairline py-0">
          <ul className="divide-y divide-hairline">
            {data.linked.slice(0, shown).map((p) => (
              <li key={p.out.id} className="grid gap-2 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <div className="min-w-0 text-sm">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium">{p.out.accountName}</span>
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="to" />
                    <span className="truncate font-medium">{p.in.accountName}</span>
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {dayLabel(p.out.date, true)}
                    {p.gap > 0 && ` → ${dayLabel(p.in.date, true)}`} · {p.out.payee} · {p.byPerson ? "linked by someone" : "linked automatically"}
                  </div>
                </div>
                <div className="flex items-center gap-2 sm:justify-end">
                  <Money cents={p.in.amountCents} currency={p.in.currency} className="text-sm" />
                  <Button size="sm" variant="ghost" disabled={!p.canUnlink || busy === p.out.id} onClick={() => unlink(p.out.id)} title={p.canUnlink ? undefined : "You need edit access to both accounts"}>
                    {busy === p.out.id ? <Spinner /> : <Unlink />} Unlink
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {data.linked.length > shown && (
            <Button variant="ghost" size="sm" className="m-2 justify-self-center" onClick={() => setShown((n) => n + 40)}>
              Show more
            </Button>
          )}
        </Card>
      )}
    </section>
  );
}
