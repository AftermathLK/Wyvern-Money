"use client";

import { Lock, Users } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { UserAvatar } from "@/components/shell/user-avatar";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { setAccountMemberLevelAction, setAccountVisibilityAction } from "@/lib/actions/accounts";
import { callAction } from "@/lib/call-action";
import type { AccountView } from "@/lib/data/accounts";
import { cn } from "@/lib/utils";

export interface MemberLite {
  id: string;
  displayName: string;
  avatarColor: string | null;
}

/**
 * Personal = only the owner sees it. Shared = every household member, as editor (categorize,
 * split, sync) or viewer (read-only). Only the owner can change this.
 */
export function SharingDialog({
  account,
  members,
  open,
  onOpenChange,
}: {
  account: AccountView;
  members: MemberLite[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const isOwner = account.accessLevel === "owner";
  const [pending, startTransition] = useTransition();
  const levelOf = (userId: string) => account.members.find((m) => m.userId === userId)?.accessLevel ?? "editor";

  function setVisibility(v: string) {
    startTransition(async () => {
      const res = await callAction(() => setAccountVisibilityAction({ accountId: account.id, visibility: v as "personal" | "shared" }));
      if (res.ok) toast.success(v === "shared" ? `${account.name} is now shared with the household.` : `${account.name} is now personal.`);
      else toast.error(res.error);
    });
  }

  function setLevel(userId: string, level: string) {
    startTransition(async () => {
      const res = await callAction(() => setAccountMemberLevelAction({ accountId: account.id, userId, level: level as "editor" | "viewer" }));
      if (!res.ok) toast.error(res.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Sharing · {account.name} {pending && <Spinner className="size-3.5" />}
          </DialogTitle>
          <DialogDescription>
            {isOwner
              ? "Household roles never grant access to personal accounts — only sharing does."
              : `Owned by ${account.ownerName}. Only the owner can change sharing.`}
          </DialogDescription>
        </DialogHeader>

        <RadioGroup value={account.visibility} onValueChange={setVisibility} disabled={!isOwner || pending} aria-label="Visibility" className="gap-2">
          <label
            className={cn(
              "flex items-start gap-3 rounded-lg border border-hairline p-3",
              account.visibility === "personal" && "border-networth/40 bg-networth-muted/40",
            )}
          >
            <RadioGroupItem value="personal" aria-label="Personal" className="mt-0.5" />
            <span className="grid gap-0.5 text-sm">
              <span className="flex items-center gap-1.5 font-medium">
                <Lock className="size-3.5" /> Personal
              </span>
              <span className="text-xs text-muted-foreground">Only you can see this account and its transactions.</span>
            </span>
          </label>
          <label
            className={cn(
              "flex items-start gap-3 rounded-lg border border-hairline p-3",
              account.visibility === "shared" && "border-networth/40 bg-networth-muted/40",
            )}
          >
            <RadioGroupItem value="shared" aria-label="Shared with household" className="mt-0.5" />
            <span className="grid gap-0.5 text-sm">
              <span className="flex items-center gap-1.5 font-medium">
                <Users className="size-3.5" /> Shared with household
              </span>
              <span className="text-xs text-muted-foreground">Everyone in the household sees it, at the level you choose.</span>
            </span>
          </label>
        </RadioGroup>

        <div className="grid gap-1">
          <div className="px-1 text-xs font-medium text-muted-foreground">Members</div>
          <ul className="divide-y divide-hairline rounded-lg border border-hairline">
            {members.map((m) => {
              const isAccountOwner = m.id === account.ownerUserId;
              const level = isAccountOwner ? "owner" : levelOf(m.id);
              const dormant = !isAccountOwner && account.visibility === "personal";
              return (
                <li key={m.id} className="flex items-center gap-3 px-3 py-2">
                  <UserAvatar name={m.displayName} color={m.avatarColor} />
                  <span className={cn("min-w-0 flex-1 truncate text-sm", dormant && "text-muted-foreground")}>
                    {m.displayName}
                    {dormant && <span className="ml-1.5 text-xs">(no access while personal)</span>}
                  </span>
                  {isAccountOwner ? (
                    <Badge variant="outline">Owner</Badge>
                  ) : isOwner ? (
                    <Select value={level} onValueChange={(v) => setLevel(m.id, v)} disabled={pending}>
                      <SelectTrigger size="sm" className="w-28">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="editor">Editor</SelectItem>
                        <SelectItem value="viewer">Viewer</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge variant="secondary" className="capitalize">
                      {level}
                    </Badge>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="px-1 pt-1 text-[11px] text-muted-foreground">
            Editors can categorize, split, tag and sync. Viewers are read-only.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
