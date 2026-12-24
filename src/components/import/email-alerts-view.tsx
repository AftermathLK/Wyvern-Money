"use client";

import { ChevronDown, CircleAlert, CreditCard, Mail, MailCheck, MoreHorizontal, RefreshCw, Settings2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { assignEmailCardAction, checkEmailNowAction, setEmailCardIgnoredAction, setEmailLinkEnabledAction } from "@/lib/actions/email";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { EmailAlertsPageData, EmailCardView, EmailMessageView } from "@/lib/data/email";
import { dayLabel, formatRelativeTime } from "@/lib/dates";
import type { EmailOutcome } from "@/lib/db/schema";
import { cn } from "@/lib/utils";
import { EmailCardAccountDialog } from "./email-card-account-dialog";
import { EmailLinkDialog } from "./email-link-dialog";

const OUTCOME: Record<EmailOutcome, { label: string; className: string }> = {
  imported: { label: "Recorded", className: "border-transparent bg-inflow-muted text-inflow" },
  duplicate: { label: "Already there", className: "" },
  waiting: { label: "Waiting", className: "border-transparent bg-warning-muted text-warning" },
  ignored: { label: "Left alone", className: "text-muted-foreground" },
  rejected: { label: "Not verified", className: "border-transparent bg-destructive/10 text-destructive" },
  unreadable: { label: "Couldn't read", className: "border-transparent bg-destructive/10 text-destructive" },
};

const KIND: Record<string, string> = { purchase: "Purchase", payment: "Payment", credit: "Credit", statement: "Statement" };

export function EmailAlertsView({ data, currency }: { data: EmailAlertsPageData; currency: string }) {
  const router = useRouter();
  const [linkOpen, setLinkOpen] = useState(false);
  const [newAccountFor, setNewAccountFor] = useState<EmailCardView | null>(null);
  const [checking, startChecking] = useTransition();
  const [toggling, startToggling] = useTransition();
  const { link } = data;

  function checkNow() {
    startChecking(async () => {
      const res = await callAction(() => checkEmailNowAction(), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      const s = res.data;
      const parts = [
        s.imported && `${s.imported} recorded`,
        s.duplicates && `${s.duplicates} already there`,
        s.waiting && `${s.waiting} waiting for a card's account`,
        s.unreadable && `${s.unreadable} couldn't be read`,
      ].filter(Boolean);
      toast.success(s.read || parts.length ? `${s.read} new ${s.read === 1 ? "email" : "emails"}${parts.length ? `: ${parts.join(", ")}` : ""}.` : "Nothing new.");
      router.refresh();
    });
  }

  function setEnabled(enabled: boolean) {
    startToggling(async () => {
      const res = await callAction(() => setEmailLinkEnabledAction({ enabled }));
      if (!res.ok) return void toast.error(res.error);
      router.refresh();
    });
  }

  return (
    <div className="grid gap-4">
      <Card className="gap-3 py-4">
        <CardHeader className="px-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <Mail className="size-4 text-muted-foreground" /> Alerts inbox
          </CardTitle>
          <CardDescription>
            For cards whose bank won&apos;t connect: their alert emails, forwarded to an inbox of their own, become transactions and
            statement balances. Just for you; nothing is sent to the AI.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 px-4">
          {link ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{link.username}</p>
                  <p className="text-xs text-muted-foreground">
                    {link.host}
                    {link.mailbox !== "INBOX" && ` · ${link.mailbox}`} ·{" "}
                    {link.enabled ? `checked ${formatRelativeTime(link.lastCheckedAt)}` : "paused"}
                    {link.lastSuccessAt && link.error && ` · last read ${formatRelativeTime(link.lastSuccessAt)}`}
                  </p>
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Switch checked={link.enabled} onCheckedChange={setEnabled} disabled={toggling} aria-label="Read this inbox every 15 minutes" />
                    Every 15 min
                  </label>
                  <Button size="sm" variant="outline" onClick={checkNow} disabled={checking}>
                    {checking ? <Spinner /> : <RefreshCw />} Check now
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label="Inbox settings" onClick={() => setLinkOpen(true)}>
                    <Settings2 />
                  </Button>
                </div>
              </div>
              {link.error && (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>The last check didn&apos;t get through</AlertTitle>
                  <AlertDescription>{link.error}</AlertDescription>
                </Alert>
              )}
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" onClick={() => setLinkOpen(true)}>
                <MailCheck /> Set up an alerts inbox
              </Button>
              <span className="text-xs text-muted-foreground">Takes about ten minutes: see how below.</span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="gap-3 py-4">
        <CardHeader className="px-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <CreditCard className="size-4 text-muted-foreground" /> Cards in your alerts
          </CardTitle>
          <CardDescription>
            Choose where each card&apos;s alerts go: a manual card, checking, savings or cash account you can edit. Until then they wait.
            Importing the card&apos;s statement later confirms them instead of adding them twice.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          {data.cards.length ? (
            <ul className="divide-y divide-hairline border-y border-hairline">
              {data.cards.map((c) => (
                <CardRow key={c.id} card={c} choices={data.accountChoices} onNewAccount={() => setNewAccountFor(c)} />
              ))}
            </ul>
          ) : (
            <p className="px-4 text-sm text-muted-foreground">
              No cards yet. A card shows up here with its first alert from {data.banks.map((b) => b.label).join(", ")}.
            </p>
          )}
        </CardContent>
      </Card>

      <RecentEmails rows={data.recent} currency={currency} />

      <SetupGuide banks={data.banks} />

      {linkOpen && <EmailLinkDialog link={link} onClose={() => setLinkOpen(false)} />}
      {newAccountFor && <EmailCardAccountDialog currency={currency} card={newAccountFor} onClose={() => setNewAccountFor(null)} />}
    </div>
  );
}

const NONE = "__none";
const NEW = "__new";

function CardRow({ card, choices, onNewAccount }: { card: EmailCardView; choices: EmailAlertsPageData["accountChoices"]; onNewAccount: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const current = card.account?.id ?? NONE;
  const listed = card.account && !choices.some((a) => a.id === card.account!.id) ? [{ id: card.account.id, name: card.account.name }, ...choices] : choices;

  function assign(value: string) {
    if (value === NEW) return onNewAccount();
    startTransition(async () => {
      const res = await callAction(() => assignEmailCardAction({ cardId: card.id, accountId: value === NONE ? null : value }));
      if (!res.ok) return void toast.error(res.error);
      const { imported, duplicates, stillWaiting } = res.data;
      if (value !== NONE) {
        toast.success(
          imported + duplicates
            ? `${imported} ${imported === 1 ? "alert" : "alerts"} recorded${duplicates ? `, ${duplicates} already there` : ""}${stillWaiting ? `, ${stillWaiting} still waiting` : ""}.`
            : "Saved. The card's next alerts go there.",
        );
      }
      router.refresh();
    });
  }

  function setIgnored(ignored: boolean) {
    startTransition(async () => {
      const res = await callAction(() => setEmailCardIgnoredAction({ cardId: card.id, ignored }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(ignored ? "This card's alerts are left alone from now on." : "This card's alerts are read again.");
      router.refresh();
    });
  }

  const counts = [
    card.recorded && `${card.recorded} recorded`,
    card.unconfirmed && `${card.unconfirmed} not on a statement yet`,
    card.waiting && `${card.waiting} waiting`,
  ].filter(Boolean);

  return (
    <li className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3", card.ignored && "opacity-60")}>
      <div className="min-w-0 flex-1 basis-56">
        <p className="truncate text-sm font-medium">
          {card.bankLabel} <span className="num text-muted-foreground">····{card.last4}</span>
          {card.cardName && <span className="font-normal text-muted-foreground"> · {card.cardName}</span>}
        </p>
        <p className="text-xs text-muted-foreground">
          {card.ignored ? "Left alone" : counts.length ? counts.join(" · ") : "No alerts recorded yet"}
          {card.lastAlertAt && ` · last alert ${formatRelativeTime(card.lastAlertAt)}`}
        </p>
        {card.accountProblem && !card.ignored && <p className="mt-1 text-xs text-destructive">{card.accountProblem}</p>}
      </div>
      {!card.ignored && (
        <Select value={current} onValueChange={assign} disabled={pending}>
          <SelectTrigger className="w-60" aria-label={`Account for ${card.bankLabel} ${card.last4}`}>
            {pending ? <Spinner /> : null}
            <SelectValue placeholder="Choose an account" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Not yet (alerts wait)</SelectItem>
            {listed.length > 0 && <SelectSeparator />}
            {listed.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
              </SelectItem>
            ))}
            <SelectSeparator />
            <SelectItem value={NEW}>New card account…</SelectItem>
          </SelectContent>
        </Select>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Card actions" disabled={pending}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {card.ignored ? (
            <DropdownMenuItem onSelect={() => setIgnored(false)}>Read this card&apos;s alerts again</DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => setIgnored(true)}>Leave this card&apos;s alerts alone</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function RecentEmails({ rows, currency }: { rows: EmailMessageView[]; currency: string }) {
  if (!rows.length) return null;
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">Recent emails</CardTitle>
        <CardDescription>What became of each email in the inbox (the emails themselves aren&apos;t kept).</CardDescription>
      </CardHeader>
      <CardContent className="@container px-0">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-y border-hairline text-xs text-muted-foreground">
              <th className="px-4 py-1.5 text-left font-normal">Received</th>
              <th className="px-2 py-1.5 text-left font-normal">Email</th>
              <th className="px-2 py-1.5 text-right font-normal">Amount</th>
              <th className="px-2 py-1.5 text-left font-normal">Result</th>
              <th className="hidden px-4 py-1.5 text-left font-normal @2xl:table-cell">Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-hairline last:border-0">
                <td className="num px-4 py-2 text-xs whitespace-nowrap text-muted-foreground">{formatRelativeTime(r.receivedAt)}</td>
                <td className="px-2 py-2">
                  <span className="block truncate">
                    {r.kind ? KIND[r.kind] : r.bankLabel ? `${r.bankLabel} email` : (r.senderDomain ?? "Email")}
                    {r.date && (r.kind !== "statement" || r.outcome === "imported") && <span className="text-muted-foreground"> · {dayLabel(r.date)}</span>}
                  </span>
                  {(r.bankLabel || r.last4) && r.kind && (
                    <span className="block text-xs text-muted-foreground">
                      {r.bankLabel} {r.last4 && <span className="num">····{r.last4}</span>}
                    </span>
                  )}
                  {r.reason && <span className="block text-xs text-muted-foreground @2xl:hidden">{r.reason}</span>}
                </td>
                <td className="px-2 py-2 text-right whitespace-nowrap">
                  {r.amountCents !== null ? (
                    <Money cents={r.amountCents} currency={currency} tone="flow" signDisplay="exceptZero" />
                  ) : r.balanceCents !== null ? (
                    <span className="text-xs text-muted-foreground">
                      owes <Money cents={r.balanceCents} currency={currency} />
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-2 py-2">
                  <Badge variant="outline" className={OUTCOME[r.outcome].className}>
                    {OUTCOME[r.outcome].label}
                  </Badge>
                </td>
                <td className="hidden px-4 py-2 text-xs text-muted-foreground @2xl:table-cell">{r.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function SetupGuide({ banks }: { banks: EmailAlertsPageData["banks"] }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-xl border border-hairline">
      <CollapsibleTrigger asChild>
        <button type="button" className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-medium">
          How to set it up
          <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pb-4 text-sm text-muted-foreground">
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            <span className="text-foreground">Make a mailbox just for alerts</span>, e.g. a new Gmail account. Turn on 2-Step
            Verification there and create an app password: Wyvern Money signs in with that, never your own password.
          </li>
          <li>
            <span className="text-foreground">Forward only bank alerts to it.</span> In your own mailbox add the new address as a
            forwarding address (Gmail: Settings → Forwarding and POP/IMAP), then a filter that forwards mail from the bank (for
            Synchrony: <code className="text-xs">from:(synchrony.com OR synchronybank.com)</code>). Your bank keeps your usual
            address.
          </li>
          <li>
            <span className="text-foreground">Turn on the alerts</span> in the bank&apos;s app or website: payments and statements,
            and purchases where the bank offers them.
          </li>
          <li>
            <span className="text-foreground">Link the inbox here</span> with its address and app password, then choose each
            card&apos;s account when its first alert arrives.
          </li>
        </ol>
        <p className="mt-3">
          Read today: {banks.map((b) => `${b.label} (${b.domains.join(", ")})`).join("; ")}. Only mail whose bank signature checks
          out (DKIM/DMARC) is read; everything else is left alone. The inbox is opened read-only and checked every 15 minutes.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}
