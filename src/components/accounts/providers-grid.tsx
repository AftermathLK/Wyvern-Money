"use client";

import { ExternalLink, Plus, Settings2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ProviderId } from "@/lib/db/schema/enums";
import type { ProviderStatus } from "@/lib/providers/config";
import { CONNECTABLE_PROVIDERS, PROVIDER_META } from "@/lib/providers/meta";
import { cn } from "@/lib/utils";
import { PROVIDER_ICONS } from "./labels";
import { ProviderConfigDialog } from "./provider-config-dialog";
import type { MemberLite } from "./sharing-dialog";

export type ConnectHandler = (provider: ProviderId) => void;

function sourceBadge(s: ProviderStatus) {
  if (!PROVIDER_META[s.provider].requiresHouseholdConfig && s.source === "none") return null;
  if (s.source === "env") return { label: "Configured · env", className: "border-inflow/30 text-inflow" };
  if (s.source === "db") return { label: "Configured", className: "border-inflow/30 text-inflow" };
  return { label: "Needs setup", className: "border-warning/40 text-warning" };
}

export function ProvidersGrid({
  providers,
  members,
  me,
  isAdmin,
  onConnect,
  busy,
}: {
  providers: Record<ProviderId, ProviderStatus>;
  members: MemberLite[];
  me: string;
  isAdmin: boolean;
  onConnect: ConnectHandler;
  busy: Partial<Record<ProviderId, boolean>>;
}) {
  const [configuring, setConfiguring] = useState<ProviderId | null>(null);

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {CONNECTABLE_PROVIDERS.map((id) => {
        const meta = PROVIDER_META[id];
        const status = providers[id];
        const Icon = PROVIDER_ICONS[id];
        const badge = sourceBadge(status);
        const ready = status.configured;
        return (
          <article key={id} className="flex flex-col gap-3 rounded-xl border border-hairline bg-card p-4">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-hairline bg-surface-raised">
                <Icon className="size-4 text-muted-foreground" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-medium">{meta.name}</h3>
                  {badge && (
                    <Badge variant="outline" className={cn("h-5 text-[11px]", badge.className)}>
                      {badge.label}
                    </Badge>
                  )}
                  {status.environment && (
                    <Badge variant="outline" className="h-5 text-[11px] capitalize text-muted-foreground">
                      {status.environment}
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">{meta.tagline}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {meta.capabilities.map((c) => (
                <span key={c} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  {c}
                </span>
              ))}
            </div>
            <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
              <Button size="sm" onClick={() => onConnect(id)} disabled={!ready || busy[id]}>
                {busy[id] ? <Spinner /> : <Plus />} {id === "manual" ? "Add account" : "Connect"}
              </Button>
              {isAdmin && meta.configFields.length > 0 && (
                <Button size="sm" variant="outline" onClick={() => setConfiguring(id)}>
                  <Settings2 /> Configure
                </Button>
              )}
              {meta.docsUrl && (
                <Button size="sm" variant="ghost" asChild className="ml-auto text-muted-foreground">
                  <a href={meta.docsUrl} target="_blank" rel="noreferrer">
                    Docs <ExternalLink />
                  </a>
                </Button>
              )}
            </div>
            {!ready && (
              <p className="text-[11px] text-muted-foreground">
                {isAdmin
                  ? "Add API keys with Configure (or environment variables) to enable connecting."
                  : "A household owner or admin needs to configure this provider first."}
              </p>
            )}
          </article>
        );
      })}
      {configuring && (
        <ProviderConfigDialog
          key={configuring}
          meta={PROVIDER_META[configuring]}
          status={providers[configuring]}
          members={members}
          me={me}
          open
          onOpenChange={(o) => !o && setConfiguring(null)}
        />
      )}
    </div>
  );
}
