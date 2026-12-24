"use client";

import { AlertTriangle, Bell, CheckCheck, CheckCircle2, Info, OctagonAlert, Settings2, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { clearReadNotificationsAction, deleteNotificationAction, fetchNotificationsAction } from "@/lib/actions/notifications";
import { markAllNotificationsReadAction, markNotificationReadAction } from "@/lib/actions/ui";
import { isSafeRedirect } from "@/lib/auth/constants";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { NotificationItem } from "@/lib/data/notifications";
import { formatRelativeTime } from "@/lib/dates";
import { NOTIFICATION_FILTERS, TYPE_LABEL, type NotificationFilter } from "@/lib/notify/catalog";
import { cn } from "@/lib/utils";

const SEVERITY = {
  info: { icon: Info, className: "text-sky-400", label: "Info" },
  success: { icon: CheckCircle2, className: "text-inflow", label: "Success" },
  warning: { icon: AlertTriangle, className: "text-warning", label: "Warning" },
  critical: { icon: OctagonAlert, className: "text-outflow", label: "Critical" },
} as const;

const POLL_MS = 60_000;
const OPEN_HASH = "#notifications";

export function NotificationBell({ items: initialItems, unread: initialUnread }: { items: NotificationItem[]; unread: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const [items, setItems] = useState(initialItems);
  const [unread, setUnread] = useState(initialUnread);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, startBusy] = useTransition();
  const [, startNav] = useTransition();
  const filterRef = useRef(filter);
  const openRef = useRef(open);

  // Server props changed (navigation / router.refresh): adopt them while showing the default list.
  const [prevProps, setPrevProps] = useState({ initialItems, initialUnread });
  if (prevProps.initialItems !== initialItems || prevProps.initialUnread !== initialUnread) {
    setPrevProps({ initialItems, initialUnread });
    setUnread(initialUnread);
    if (filter === "all") setItems(initialItems);
  }

  const load = useCallback(async (f: NotificationFilter, before?: Date) => {
    setLoading(true);
    const res = await callAction(() => fetchNotificationsAction({ filter: f, before: before?.toISOString() ?? null }), NO_ANSWER_READ);
    setLoading(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    // Ignore a stale answer if the filter changed meanwhile.
    if (filterRef.current !== f) return;
    setItems((prev) => (before ? [...prev, ...res.data.items] : res.data.items));
    setHasMore(res.data.hasMore);
    setUnread(res.data.unread);
  }, []);

  const refreshBadge = useCallback(async () => {
    const res = await callAction(() => fetchNotificationsAction({ filter: openRef.current ? filterRef.current : "all" }), NO_ANSWER_READ);
    if (!res.ok) return;
    setUnread(res.data.unread);
    if (openRef.current || filterRef.current === "all") {
      setItems(res.data.items);
      setHasMore(res.data.hasMore);
    }
  }, []);

  // Live updates: a push arrived (the service worker posts a message), the tab became visible, or a minute passed.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "dm:notification") void refreshBadge();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshBadge();
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshBadge();
    }, POLL_MS);
    return () => {
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [refreshBadge]);

  // Deep link: /anything#notifications opens the drawer (quiet-hours summary pushes use it).
  useEffect(() => {
    const onHash = () => {
      if (window.location.hash !== OPEN_HASH) return;
      history.replaceState(null, "", window.location.pathname + window.location.search);
      openRef.current = true;
      setOpen(true);
      void load(filterRef.current);
    };
    const t = window.setTimeout(onHash, 0);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("hashchange", onHash);
    };
  }, [load]);

  function onOpenChange(next: boolean) {
    setOpen(next);
    openRef.current = next;
    if (next) void load(filterRef.current);
  }

  function chooseFilter(f: NotificationFilter) {
    filterRef.current = f;
    setFilter(f);
    setItems([]);
    void load(f);
  }

  function openItem(n: NotificationItem) {
    if (!n.readAt) {
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date() } : x)));
      setUnread((u) => Math.max(0, u - 1));
    }
    startNav(async () => {
      if (!n.readAt) await callAction(() => markNotificationReadAction(n.id));
      if (n.url && isSafeRedirect(n.url)) {
        setOpen(false);
        openRef.current = false;
        router.push(n.url);
      }
    });
  }

  function remove(n: NotificationItem) {
    setItems((prev) => prev.filter((x) => x.id !== n.id));
    if (!n.readAt) setUnread((u) => Math.max(0, u - 1));
    startBusy(async () => {
      const res = await callAction(() => deleteNotificationAction(n.id));
      if (!res.ok) toast.error(res.error);
    });
  }

  function markAll() {
    setItems((prev) => prev.map((x) => (x.readAt ? x : { ...x, readAt: new Date() })));
    setUnread(0);
    startBusy(async () => {
      const res = await callAction(() => markAllNotificationsReadAction());
      if (!res.ok) toast.error(res.error);
      if (filterRef.current === "unread") void load("unread");
    });
  }

  function clearRead() {
    startBusy(async () => {
      const res = await callAction(() => clearReadNotificationsAction());
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.data ? `Removed ${res.data} read notification${res.data === 1 ? "" : "s"}.` : "Nothing to clear.");
      void load(filterRef.current);
    });
  }

  const empty = filter === "unread" ? "No unread notifications." : filter === "all" ? "You’re all caught up." : "Nothing here yet.";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={unread ? `Notifications (${unread} unread)` : "Notifications"} className="relative">
          <Bell />
          {unread > 0 && (
            <span className="num absolute top-1 right-1 grid h-4 min-w-4 place-items-center rounded-full bg-outflow px-1 text-[10px] leading-none font-semibold text-background">
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="gap-3 border-b border-hairline pb-3">
          <div>
            <SheetTitle>Notifications</SheetTitle>
            <SheetDescription>
              {unread > 0 ? (
                <>
                  <span className="num">{unread}</span> unread
                </>
              ) : (
                "Alerts, bills, digests and sync problems."
              )}
            </SheetDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="xs" disabled={busy || unread === 0} onClick={markAll}>
              <CheckCheck /> Mark all read
            </Button>
            <Button variant="ghost" size="xs" disabled={busy} onClick={clearRead}>
              <Trash2 /> Clear read
            </Button>
            <Button variant="ghost" size="xs" asChild className="ml-auto">
              <Link href="/settings/notifications" onClick={() => onOpenChange(false)}>
                <Settings2 /> Settings
              </Link>
            </Button>
          </div>
          <div role="tablist" aria-label="Filter notifications" className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none]">
            {NOTIFICATION_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                role="tab"
                aria-selected={filter === f.value}
                onClick={() => chooseFilter(f.value)}
                className={cn(
                  "shrink-0 rounded-full border px-2.5 py-1 text-xs transition-colors",
                  filter === f.value
                    ? "border-transparent bg-foreground text-background"
                    : "border-hairline text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {f.label}
                {f.value === "unread" && unread > 0 && <span className="num ml-1 opacity-70">{unread}</span>}
              </button>
            ))}
          </div>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          {items.length === 0 ? (
            <div className="grid place-items-center p-8 text-sm text-muted-foreground">{loading ? <Spinner /> : empty}</div>
          ) : (
            <ul className="divide-y divide-hairline">
              {items.map((n) => {
                const S = SEVERITY[n.severity] ?? SEVERITY.info;
                return (
                  <li key={n.id} className={cn("group relative", !n.readAt && "bg-networth-muted/40")}>
                    <button type="button" onClick={() => openItem(n)} className="flex w-full gap-3 py-3 pr-10 pl-4 text-left transition-colors hover:bg-muted/50">
                      <S.icon className={cn("mt-0.5 size-4 shrink-0", S.className)} aria-label={S.label} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className={cn("line-clamp-2 text-sm", !n.readAt && "font-medium")}>{n.title}</span>
                        </span>
                        {n.body && <span className="mt-0.5 line-clamp-3 block text-xs text-muted-foreground">{n.body}</span>}
                        <span className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span>{TYPE_LABEL[n.type as keyof typeof TYPE_LABEL] ?? "Notice"}</span>
                          <span aria-hidden>·</span>
                          <span suppressHydrationWarning>{formatRelativeTime(n.createdAt)}</span>
                          {!n.readAt && <span className="ml-1 size-1.5 rounded-full bg-networth" aria-label="Unread" />}
                        </span>
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Delete notification"
                      className="absolute top-2.5 right-2 text-muted-foreground opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                      onClick={() => remove(n)}
                    >
                      <X />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {hasMore && (
            <div className="p-3 text-center">
              <Button variant="ghost" size="sm" disabled={loading} onClick={() => load(filter, items.at(-1)?.createdAt ? new Date(items.at(-1)!.createdAt) : undefined)}>
                {loading ? <Spinner /> : "Load older"}
              </Button>
            </div>
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
