"use client";

import { BellRing, Check, Monitor, Pencil, Send, ShieldAlert, Smartphone, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  removePushDeviceAction,
  renamePushDeviceAction,
  sendTestNotificationAction,
  subscribePushAction,
  unsubscribePushAction,
} from "@/lib/actions/notifications";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { PushDeviceView } from "@/lib/data/notifications";
import { formatRelativeTime } from "@/lib/dates";
import { deviceLabel } from "@/lib/device";
import type { DeviceResult } from "@/lib/notify/push";
import { currentSubscription, pushSupport, subscribeThisBrowser, subscriptionJson } from "@/lib/push-client";
import { readAgainWhenBack } from "@/lib/read-again";
import { cn } from "@/lib/utils";

const noop = () => () => {};
const supportCode = () => {
  const s = pushSupport();
  return s.ok ? "ok" : s.reason;
};

const SUPPORT_HELP: Record<string, { title: string; body: string }> = {
  insecure: {
    title: "Push needs HTTPS",
    body: "Browsers only allow Web Push on secure origins (https:// or localhost). Put Wyvern Money behind a reverse proxy with a certificate (Nginx Proxy Manager, Caddy, Traefik, SWAG…) and open it through that address. In-app notifications keep working meanwhile.",
  },
  "ios-not-installed": {
    title: "Install the app first",
    body: "On iPhone and iPad, push works only for installed web apps: tap Share → Add to Home Screen, open Wyvern Money from the Home Screen, then enable push here.",
  },
  unsupported: { title: "Not supported here", body: "This browser doesn't support Web Push. Try a current Chrome, Edge, Firefox or Safari." },
  denied: {
    title: "Notifications are blocked",
    body: "This site is blocked from showing notifications. Allow them in the browser's site settings (the icon left of the address), then reload this page.",
  },
};

export function PushDevicesCard({
  devices,
  vapidPublicKey,
  pushEnabled,
}: {
  devices: PushDeviceView[];
  vapidPublicKey: string | null;
  pushEnabled: boolean;
}) {
  const router = useRouter();
  const support = useSyncExternalStore(noop, supportCode, () => "ssr");
  const defaultLabel = useSyncExternalStore(noop, () => deviceLabel(navigator.userAgent).label, () => "");
  const [thisTail, setThisTail] = useState<string | null | undefined>(undefined);
  const [label, setLabel] = useState("");
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [results, setResults] = useState<DeviceResult[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const refreshThis = useCallback(async () => {
    const sub = await currentSubscription().catch(() => null);
    setThisTail(sub ? sub.endpoint.slice(-24) : null);
  }, []);

  useEffect(() => {
    if (support !== "ok") return;
    let live = true;
    currentSubscription()
      .catch(() => null)
      .then((sub) => live && setThisTail(sub ? sub.endpoint.slice(-24) : null));
    return () => {
      live = false;
    };
  }, [support]);

  const thisDevice = thisTail ? devices.find((d) => d.endpointTail === thisTail) : undefined;

  function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    startTransition(async () => {
      try {
        await fn();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Something went wrong.");
      } finally {
        setBusy(null);
        void readAgainWhenBack(router);
      }
    });
  }

  const enable = () =>
    run("enable", async () => {
      if (!vapidPublicKey) throw new Error("The server has no push keys.");
      const sub = await subscribeThisBrowser(vapidPublicKey);
      const res = await callAction(() => subscribePushAction({ ...subscriptionJson(sub), deviceLabel: (label || defaultLabel).trim() }));
      if (!res.ok) throw new Error(res.error);
      await refreshThis();
      toast.success("Push is on for this device. Send a test to check it.");
    });

  const disableHere = () =>
    run("disable", async () => {
      const sub = await currentSubscription();
      if (sub) {
        await callAction(() => unsubscribePushAction({ endpoint: sub.endpoint }));
        await sub.unsubscribe().catch(() => {});
      }
      await refreshThis();
      toast.success("This device won't receive push any more.");
    });

  const test = (subscriptionId: string | null) =>
    run(subscriptionId ?? "test-all", async () => {
      const res = await callAction(() => sendTestNotificationAction({ subscriptionId }), NO_ANSWER_READ);
      if (!res.ok) throw new Error(res.error);
      setResults(res.data.results);
      const { sent, failed, removed } = res.data;
      if (!res.data.devices) toast.warning("No devices registered yet.");
      else if (failed === 0) toast.success(`Test sent to ${sent} device${sent === 1 ? "" : "s"}.`);
      else toast.warning(`Sent ${sent}, failed ${failed}${removed ? ` (${removed} expired device${removed === 1 ? "" : "s"} removed)` : ""}.`);
    });

  const help = SUPPORT_HELP[support];

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellRing className="size-4" /> Push devices
        </CardTitle>
        <CardDescription>Phones and browsers that get alerts even when Wyvern Money is closed. Expired devices are removed automatically.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {!pushEnabled && (
          <Alert>
            <ShieldAlert />
            <AlertDescription>Push is switched off in your preferences, so devices below won&apos;t get alerts (tests still go through).</AlertDescription>
          </Alert>
        )}
        {!vapidPublicKey ? (
          <Alert variant="destructive">
            <ShieldAlert />
            <AlertTitle>Push keys unavailable</AlertTitle>
            <AlertDescription>The server couldn&apos;t load or create its VAPID keys. Check APP_ENCRYPTION_KEY and the server log.</AlertDescription>
          </Alert>
        ) : support === "ssr" ? (
          <div className="grid h-16 place-items-center">
            <Spinner />
          </div>
        ) : help ? (
          <Alert>
            <ShieldAlert />
            <AlertTitle>{help.title}</AlertTitle>
            <AlertDescription>{help.body}</AlertDescription>
          </Alert>
        ) : thisDevice ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-inflow/30 bg-inflow/5 px-3 py-2.5 text-sm">
            <Check className="size-4 text-inflow" aria-hidden />
            <span className="min-w-0 flex-1">
              This device receives push as <span className="font-medium">{thisDevice.label ?? "Unnamed device"}</span>.
            </span>
            <Button size="xs" variant="outline" disabled={!!busy} onClick={() => test(thisDevice.id)}>
              {busy === thisDevice.id ? <Spinner /> : <Send />} Test
            </Button>
            <Button size="xs" variant="ghost" disabled={!!busy} onClick={disableHere}>
              {busy === "disable" ? <Spinner /> : null} Turn off here
            </Button>
          </div>
        ) : (
          <div className="grid gap-2 rounded-lg border border-dashed border-hairline px-3 py-3">
            <p className="text-sm">This device isn&apos;t receiving push yet.</p>
            <div className="flex flex-wrap gap-2">
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={defaultLabel || "Device name"}
                maxLength={60}
                aria-label="Device name"
                className="max-w-60 flex-1"
              />
              <Button size="sm" onClick={enable} disabled={!!busy || thisTail === undefined}>
                {busy === "enable" ? <Spinner /> : <BellRing />} Enable on this device
              </Button>
            </div>
          </div>
        )}
      </CardContent>

      {devices.length > 0 && (
        <ul className="divide-y divide-hairline border-y border-hairline">
          {devices.map((d) => {
            const mobile = deviceLabel(d.userAgent).mobile;
            const Icon = mobile ? Smartphone : Monitor;
            const result = results?.find((r) => r.subscriptionId === d.id);
            const isThis = d.endpointTail === thisTail;
            return (
              <li key={d.id} className="flex items-center gap-3 px-6 py-2.5">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  {editing?.id === d.id ? (
                    <form
                      className="flex gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const value = editing.value;
                        run(`rename-${d.id}`, async () => {
                          const res = await callAction(() => renamePushDeviceAction({ id: d.id, label: value }));
                          if (!res.ok) throw new Error(res.error);
                          setEditing(null);
                        });
                      }}
                    >
                      <Input
                        autoFocus
                        value={editing.value}
                        maxLength={60}
                        onChange={(e) => setEditing({ id: d.id, value: e.target.value })}
                        className="h-7"
                        aria-label="Device name"
                      />
                      <Button size="icon-sm" type="submit" variant="outline" aria-label="Save name">
                        <Check />
                      </Button>
                      <Button size="icon-sm" type="button" variant="ghost" aria-label="Cancel" onClick={() => setEditing(null)}>
                        <X />
                      </Button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2 text-sm">
                      <span className="truncate">{d.label ?? deviceLabel(d.userAgent).label}</span>
                      {isThis && (
                        <Badge variant="outline" className="h-4 border-inflow/30 px-1.5 text-[10px] text-inflow">
                          This device
                        </Badge>
                      )}
                    </div>
                  )}
                  <div className="truncate text-xs text-muted-foreground" suppressHydrationWarning>
                    {d.service} · added {formatRelativeTime(d.createdAt)} · last delivered {formatRelativeTime(d.lastSuccessAt)}
                  </div>
                  {(d.lastError || result) && (
                    <div className={cn("mt-0.5 truncate text-xs", result?.ok ? "text-inflow" : "text-outflow")} title={result?.error ?? d.lastError ?? undefined}>
                      {result
                        ? result.ok
                          ? `Test delivered to the push service (HTTP ${result.status}).`
                          : `Test failed${result.status ? ` (HTTP ${result.status})` : ""}: ${result.error}${result.removed ? " — device removed" : ""}`
                        : d.failureCount
                          ? `Refused ${d.failureCount} time${d.failureCount === 1 ? "" : "s"} in a row: ${d.lastError}`
                          : `Last alert not delivered: ${d.lastError}`}
                    </div>
                  )}
                </div>
                {editing?.id !== d.id && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button size="icon-sm" variant="ghost" aria-label={`Send a test to ${d.label ?? "this device"}`} disabled={!!busy} onClick={() => test(d.id)}>
                      {busy === d.id ? <Spinner /> : <Send />}
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label="Rename device" disabled={!!busy} onClick={() => setEditing({ id: d.id, value: d.label ?? "" })}>
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Remove device"
                      disabled={!!busy}
                      onClick={() =>
                        run(`remove-${d.id}`, async () => {
                          if (isThis) {
                            const sub = await currentSubscription();
                            await sub?.unsubscribe().catch(() => {});
                          }
                          const res = await callAction(() => removePushDeviceAction({ id: d.id }));
                          if (!res.ok) throw new Error(res.error);
                          await refreshThis();
                        })
                      }
                    >
                      <Trash2 />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <CardFooter className="justify-between gap-2 pt-4">
        <span className="text-xs text-muted-foreground">
          <span className="num">{devices.length}</span> device{devices.length === 1 ? "" : "s"}
        </span>
        <Button size="sm" variant="outline" disabled={!devices.length || !!busy} onClick={() => test(null)}>
          {busy === "test-all" ? <Spinner /> : <Send />} Send test to all
        </Button>
      </CardFooter>
    </Card>
  );
}
