"use client";

import { BellDot, Moon, Newspaper, Send } from "lucide-react";
import { useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { sendDigestNowAction, updateNotificationPrefsAction } from "@/lib/actions/notifications";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { centsToDecimalString, parseMoneyToCents } from "@/lib/money";
import type { NotificationPrefs } from "@/lib/notify/engine";
import { minutesToTime, timeToMinutes } from "@/lib/notify/catalog";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => new Date(Date.UTC(2020, 0, 1, h)).toLocaleTimeString("en-US", { hour: "numeric", timeZone: "UTC" });
const noop = () => () => {};
const EMPTY: string[] = [];
let zoneCache: string[] | null = null;
/** Stable snapshot for useSyncExternalStore (a fresh array each call would loop forever). */
const zones = () => (zoneCache ??= typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : EMPTY);

function Row({ id, label, hint, children }: { id?: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <Label htmlFor={id} className="text-sm font-normal">
          {label}
        </Label>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function NotificationPrefsCard({ prefs, householdTimezone, currency }: { prefs: NotificationPrefs; householdTimezone: string; currency: string }) {
  const [p, setP] = useState(prefs);
  const [threshold, setThreshold] = useState(centsToDecimalString(prefs.largeTransactionThresholdCents));
  const [lowLine, setLowLine] = useState(centsToDecimalString(prefs.lowBalanceThresholdCents));
  const [quiet, setQuiet] = useState({
    on: prefs.quietHoursStart !== null && prefs.quietHoursEnd !== null,
    start: minutesToTime(prefs.quietHoursStart ?? 22 * 60),
    end: minutesToTime(prefs.quietHoursEnd ?? 7 * 60),
  });
  const [saving, startSave] = useTransition();
  const [sending, startSend] = useTransition();
  const timezones = useSyncExternalStore(noop, zones, () => EMPTY);
  const set = <K extends keyof NotificationPrefs>(k: K, v: NotificationPrefs[K]) => setP((x) => ({ ...x, [k]: v }));

  function save() {
    const cents = parseMoneyToCents(threshold);
    if (cents === null || cents < 100) {
      toast.error(cents === null ? "Enter the large-transaction amount like 250 or 250.50." : "Enter a large-transaction amount of at least 1.00.");
      return;
    }
    const lowCents = parseMoneyToCents(lowLine);
    if (lowCents === null) {
      toast.error("Enter the low-balance amount like 100 or 100.50 (0 warns only before an overdraft).");
      return;
    }
    const start = quiet.on ? timeToMinutes(quiet.start) : null;
    const end = quiet.on ? timeToMinutes(quiet.end) : null;
    if (quiet.on && (start === null || end === null || start === end)) {
      toast.error("Quiet hours need two different times.");
      return;
    }
    startSave(async () => {
      const res = await callAction(() => updateNotificationPrefsAction({
        inAppEnabled: p.inAppEnabled,
        pushEnabled: p.pushEnabled,
        quietHoursStart: start,
        quietHoursEnd: end,
        timezone: p.timezone?.trim() || null,
        notifyLargeTransactions: p.notifyLargeTransactions,
        largeTransactionThresholdCents: Math.abs(cents),
        notifyBudget: p.notifyBudget,
        notifyBills: p.notifyBills,
        billReminderDays: p.billReminderDays,
        notifyLowBalance: p.notifyLowBalance,
        lowBalanceThresholdCents: Math.abs(lowCents),
        lowBalanceDays: p.lowBalanceDays,
        notifySubscriptions: p.notifySubscriptions,
        notifyFees: p.notifyFees,
        notifyRefunds: p.notifyRefunds,
        notifyCollectibles: p.notifyCollectibles,
        notifyConnectionErrors: p.notifyConnectionErrors,
        digestFrequency: p.digestFrequency,
        digestHour: p.digestHour,
      }));
      if (res.ok) toast.success("Notification preferences saved.");
      else toast.error(res.error);
    });
  }

  function sendDigest() {
    startSend(async () => {
      const res = await callAction(() => sendDigestNowAction(), NO_ANSWER_READ);
      if (res.ok) toast.success("Digest sent — check the bell.");
      else toast.error(res.error);
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellDot className="size-4" /> What to notify you about
        </CardTitle>
        <CardDescription>
          Alerts about a personal account go only to its owner; alerts about a shared account go to every member who has them on.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <Row id="inApp" label="In-app notifications" hint="The bell in the top bar.">
          <Switch id="inApp" checked={p.inAppEnabled} onCheckedChange={(v) => set("inAppEnabled", v)} />
        </Row>
        <Row id="push" label="Push notifications" hint="To the devices listed under Push devices.">
          <Switch id="push" checked={p.pushEnabled} onCheckedChange={(v) => set("pushEnabled", v)} />
        </Row>

        <Separator />

        <Row id="large" label="Large transactions" hint="Any charge or deposit at or above this amount, pending or posted.">
          <Switch id="large" checked={p.notifyLargeTransactions} onCheckedChange={(v) => set("notifyLargeTransactions", v)} />
        </Row>
        {p.notifyLargeTransactions && (
          <div className="-mt-2 flex items-center gap-2 pl-0.5">
            <Label htmlFor="threshold" className="text-xs text-muted-foreground">
              At least
            </Label>
            <div className="relative w-32">
              <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{currency}</span>
              <Input id="threshold" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} className="num pl-11 text-right" />
            </div>
          </div>
        )}
        <Row id="budget" label="Budget warnings" hint="When a spending category reaches 80% and 100% of its monthly budget (bills: when over plan).">
          <Switch id="budget" checked={p.notifyBudget} onCheckedChange={(v) => set("notifyBudget", v)} />
        </Row>
        <Row id="bills" label="Upcoming bills" hint="Recurring bills, once each, ahead of the due date.">
          <Switch id="bills" checked={p.notifyBills} onCheckedChange={(v) => set("notifyBills", v)} />
        </Row>
        {p.notifyBills && (
          <div className="-mt-2 flex items-center gap-2 pl-0.5 text-xs text-muted-foreground">
            Remind me
            <Select value={String(p.billReminderDays)} onValueChange={(v) => set("billReminderDays", Number(v))}>
              <SelectTrigger size="sm" className="w-32" aria-label="Days before due date">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...new Set([0, 1, 2, 3, 5, 7, p.billReminderDays])].sort((a, b) => a - b).map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {d === 0 ? "on the day" : `${d} day${d === 1 ? "" : "s"} before`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <Row
          id="lowBalance"
          label="Low balance ahead"
          hint="When a checking, savings or cash account you can see is forecast to drop below this amount, from bills, income, card payments and everyday spending."
        >
          <Switch id="lowBalance" checked={p.notifyLowBalance} onCheckedChange={(v) => set("notifyLowBalance", v)} />
        </Row>
        {p.notifyLowBalance && (
          <div className="-mt-2 flex flex-wrap items-center gap-2 pl-0.5 text-xs text-muted-foreground">
            <Label htmlFor="lowLine" className="text-xs font-normal text-muted-foreground">
              Below
            </Label>
            <div className="relative w-32">
              <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{currency}</span>
              <Input id="lowLine" inputMode="decimal" value={lowLine} onChange={(e) => setLowLine(e.target.value)} className="num pl-11 text-right" />
            </div>
            within
            <Select value={String(p.lowBalanceDays)} onValueChange={(v) => set("lowBalanceDays", Number(v))}>
              <SelectTrigger size="sm" className="w-28" aria-label="Days ahead">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...new Set([7, 14, 30, p.lowBalanceDays])].sort((a, b) => a - b).map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {d} days
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <Row
          id="subscriptions"
          label="Subscriptions"
          hint="When a subscription's charge goes up, and a week before a yearly or half-yearly one renews."
        >
          <Switch id="subscriptions" checked={p.notifySubscriptions} onCheckedChange={(v) => set("notifySubscriptions", v)} />
        </Row>
        <Row id="fees" label="Fees and interest" hint="When a fee or an interest charge posts to one of your accounts (a home loan's interest never alerts).">
          <Switch id="fees" checked={p.notifyFees} onCheckedChange={(v) => set("notifyFees", v)} />
        </Row>
        <Row id="refunds" label="Refunds" hint="When a deposit that may be a refund you're expecting arrives, and when one is late.">
          <Switch id="refunds" checked={p.notifyRefunds} onCheckedChange={(v) => set("notifyRefunds", v)} />
        </Row>
        <Row
          id="collectibles"
          label="Collection prices"
          hint="When the market price of a collection item crosses a price alert you set on it (once per crossing)."
        >
          <Switch id="collectibles" checked={p.notifyCollectibles} onCheckedChange={(v) => set("notifyCollectibles", v)} />
        </Row>
        <Row id="conn" label="Connection problems" hint="When a bank you linked fails to sync or needs you to sign in again.">
          <Switch id="conn" checked={p.notifyConnectionErrors} onCheckedChange={(v) => set("notifyConnectionErrors", v)} />
        </Row>

        <Separator />

        <div className="grid gap-2">
          <div className="flex items-center gap-2 text-sm">
            <Newspaper className="size-4 text-muted-foreground" aria-hidden /> Net worth &amp; cash-flow digest
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Select value={p.digestFrequency} onValueChange={(v) => set("digestFrequency", v as NotificationPrefs["digestFrequency"])}>
              <SelectTrigger size="sm" className="w-32" aria-label="Digest frequency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off">Off</SelectItem>
                <SelectItem value="daily">Daily</SelectItem>
                <SelectItem value="weekly">Weekly (Mon)</SelectItem>
                <SelectItem value="monthly">Monthly (1st)</SelectItem>
              </SelectContent>
            </Select>
            at
            <Select value={String(p.digestHour)} onValueChange={(v) => set("digestHour", Number(v))}>
              <SelectTrigger size="sm" className="w-24" aria-label="Digest hour">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HOURS.map((h) => (
                  <SelectItem key={h} value={String(h)}>
                    {hourLabel(h)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="xs" variant="ghost" onClick={sendDigest} disabled={sending} className="ml-auto">
              {sending ? <Spinner /> : <Send />} Send one now
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Bill reminders also go out at this hour.</p>
        </div>

        <Separator />

        <Row id="quiet" label="Quiet hours" hint="Pushes wait until quiet hours end, then arrive as one summary. Security notices still come through.">
          <Switch id="quiet" checked={quiet.on} onCheckedChange={(on) => setQuiet((q) => ({ ...q, on }))} />
        </Row>
        {quiet.on && (
          <div className="-mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <Moon className="size-3.5" aria-hidden />
            <Input type="time" aria-label="Quiet hours start" value={quiet.start} onChange={(e) => setQuiet((q) => ({ ...q, start: e.target.value }))} className="num h-7 w-28" />
            to
            <Input type="time" aria-label="Quiet hours end" value={quiet.end} onChange={(e) => setQuiet((q) => ({ ...q, end: e.target.value }))} className="num h-7 w-28" />
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="tz" className="text-sm font-normal">
            Time zone
          </Label>
          <Input
            id="tz"
            list="tz-list"
            value={p.timezone ?? ""}
            placeholder={`Household default (${householdTimezone})`}
            onChange={(e) => set("timezone", e.target.value)}
            className="max-w-72"
          />
          <datalist id="tz-list">
            {timezones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </div>
      </CardContent>
      <CardFooter className="justify-end border-t border-hairline pt-4">
        <Button size="sm" onClick={save} disabled={saving}>
          {saving && <Spinner />} Save preferences
        </Button>
      </CardFooter>
    </Card>
  );
}
