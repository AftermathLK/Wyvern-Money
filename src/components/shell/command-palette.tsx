"use client";

import { FileText, Landmark, Layers, Plus, RefreshCw, Search, Store, Tag, User, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { Spinner } from "@/components/ui/spinner";
import { syncConnectionAction } from "@/lib/actions/connections";
import { loadPaletteAction } from "@/lib/actions/palette";
import { setScopeAction } from "@/lib/actions/ui";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { PaletteData } from "@/lib/data/palette";
import { readAgainWhenBack } from "@/lib/read-again";
import { SCOPE_LABELS, SCOPES, type Scope } from "@/lib/scope";
import { PALETTE_PAGES, paletteMatch } from "./palette-pages";

/** The lists are loaded again when the palette opens after this long. */
const FRESH_MS = 60_000;
const SCOPE_ICONS = { all: Layers, family: Users, personal: User } as const;

/**
 * Ctrl/Cmd+K: go to a page, account, category or merchant, or add a transaction, review, sync or
 * switch scope. Lists only what the person can see in the current scope ("/" still searches).
 */
export function CommandPalette({ scope, isAdmin }: { scope: Scope; isAdmin: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [data, setData] = useState<{ scope: Scope; at: number; value: PaletteData } | null>(null);
  const [loading, startLoading] = useTransition();

  function show() {
    setOpen(true);
    if (data && data.scope === scope && Date.now() - data.at < FRESH_MS) return;
    startLoading(async () => {
      const res = await callAction(() => loadPaletteAction(), NO_ANSWER_READ);
      if (res.ok) setData({ scope, at: Date.now(), value: res.data });
      else toast.error(res.error);
    });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      if (open) setOpen(false);
      else show();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function close() {
    setOpen(false);
    setSearch("");
  }
  function go(href: string) {
    close();
    router.push(href);
  }
  function switchScope(to: Scope) {
    close();
    void callAction(() => setScopeAction(to), NO_ANSWER_READ).then((res) => {
      if (!res.ok) toast.error(res.error);
      else toast.success(`Showing ${SCOPE_LABELS[to]}.`);
    });
  }
  async function syncAll(ids: string[]) {
    close();
    const t = toast.loading(ids.length === 1 ? "Syncing…" : `Syncing ${ids.length} connections…`);
    let added = 0;
    let updated = 0;
    let failed = 0;
    // Another member's connection says only that it synced: the counts are of the person's own.
    let uncounted = 0;
    for (const connectionId of ids) {
      const res = await callAction(() => syncConnectionAction({ connectionId }), NO_ANSWER_READ);
      if (!res.ok || res.data.status === "error") failed++;
      else if (!res.data.counts) uncounted++;
      else {
        added += res.data.counts.added;
        updated += res.data.counts.updated;
      }
    }
    toast.dismiss(t);
    const counts = uncounted === ids.length - failed ? "" : ` ${added} new, ${updated} updated${uncounted ? " in your own connections" : ""}.`;
    if (failed) toast.error(`${failed} of ${ids.length} couldn't sync (Accounts shows which).${counts}`);
    else toast.success(`Sync finished.${counts}`);
    setData(null);
    void readAgainWhenBack(router);
  }

  const p = data?.scope === scope ? data.value : null;
  const typed = search.trim();
  const pages = PALETTE_PAGES.filter((pg) => isAdmin || !pg.adminOnly);

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => (o ? show() : close())}
      title="Go to or do"
      description="Pages, accounts, categories, merchants and actions"
      className="sm:max-w-xl"
    >
      <Command filter={paletteMatch}>
        <CommandInput placeholder="Go to a page, account, category, merchant, or do something…" value={search} onValueChange={setSearch} />
        <CommandList className="max-h-[min(60dvh,26rem)]">
          <CommandEmpty>{loading ? "Loading…" : "Nothing here by that name."}</CommandEmpty>

          <CommandGroup heading="Actions">
            {p?.canAdd !== false && (
              <CommandItem value="action:add" keywords={["Add transaction", "new entry cash"]} onSelect={() => go("/transactions?add=1")}>
                <Plus /> Add transaction
              </CommandItem>
            )}
            <CommandItem value="action:review" keywords={["Review transactions", "quick needs review"]} onSelect={() => go("/transactions/review")}>
              <Layers /> Review transactions
              {p && p.reviewCount > 0 && <CommandShortcut className="num">{p.reviewCount} waiting</CommandShortcut>}
            </CommandItem>
            {p && p.syncable.length > 0 && (
              <CommandItem value="action:sync" keywords={["Sync now", "refresh banks connections"]} onSelect={() => void syncAll(p.syncable)}>
                <RefreshCw /> Sync now
                <CommandShortcut className="num">{p.syncable.length === 1 ? "1 connection" : `${p.syncable.length} connections`}</CommandShortcut>
              </CommandItem>
            )}
            {SCOPES.filter((s) => s !== scope).map((s) => {
              const Icon = SCOPE_ICONS[s];
              return (
                <CommandItem key={s} value={`scope:${s}`} keywords={[`Show ${SCOPE_LABELS[s]}`, "switch scope"]} onSelect={() => switchScope(s)}>
                  <Icon /> Show {SCOPE_LABELS[s]}
                </CommandItem>
              );
            })}
          </CommandGroup>

          <CommandGroup heading="Pages">
            {pages.map((pg) => (
              <CommandItem key={pg.href} value={`page:${pg.href}`} keywords={[pg.label, pg.section ?? "", pg.also ?? ""]} onSelect={() => go(pg.href)}>
                <FileText />
                <span className="truncate">{pg.label}</span>
                {pg.section && <span className="truncate text-xs text-muted-foreground">{pg.section}</span>}
              </CommandItem>
            ))}
          </CommandGroup>

          {/* Accounts, categories and merchants show once something is typed, so the first view stays short. */}
          {typed && p && (
            <>
              {p.accounts.length > 0 && (
                <CommandGroup heading="Accounts">
                  {p.accounts.map((a) => (
                    <CommandItem key={a.id} value={`account:${a.id}`} keywords={[a.name, a.institution ?? "", "account"]} onSelect={() => go(`/transactions?account=${a.id}`)}>
                      <Landmark />
                      <span className="truncate">{a.name}</span>
                      {a.institution && <span className="truncate text-xs text-muted-foreground">{a.institution}</span>}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {p.categories.length > 0 && (
                <CommandGroup heading="Categories">
                  {p.categories.map((c) => (
                    <CommandItem key={c.id} value={`category:${c.id}`} keywords={[c.name, c.groupName, "category"]} onSelect={() => go(`/transactions?category=${c.id}`)}>
                      <Tag />
                      <span className="truncate">{c.name}</span>
                      <span className="truncate text-xs text-muted-foreground">{c.groupName}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {p.merchants.length > 0 && (
                <CommandGroup heading="Merchants">
                  {p.merchants.map((m, i) => (
                    <CommandItem key={`${m.name}-${i}`} value={`merchant:${i}`} keywords={[m.name, "merchant"]} onSelect={() => go(`/transactions?q=${encodeURIComponent(m.name.slice(0, 100))}`)}>
                      <Store />
                      <span className="truncate">{m.name}</span>
                      <CommandShortcut className="num">{m.count}</CommandShortcut>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
            </>
          )}
          {typed && !p && loading && (
            <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <Spinner className="size-3" /> Loading accounts, categories and merchants…
            </div>
          )}

          {/* Always offered while typing, after whatever has that name: Enter opens the page, and searches when nothing matches. */}
          {typed && (
            <CommandGroup forceMount>
              <CommandItem forceMount value="action:search" onSelect={() => go(`/transactions?q=${encodeURIComponent(typed.slice(0, 100))}`)}>
                <Search /> Search transactions for “{typed.slice(0, 60)}”
              </CommandItem>
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
