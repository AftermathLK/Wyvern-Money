"use client";

import { LogOut, Monitor, Moon, Settings, ShieldCheck, Sun } from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { logoutAction } from "@/lib/actions/auth";
import { unsubscribePushAction } from "@/lib/actions/notifications";
import { callAction } from "@/lib/call-action";
import { currentSubscription } from "@/lib/push-client";
import { UserAvatar } from "./user-avatar";

export interface ShellUser {
  displayName: string;
  email: string;
  role: "owner" | "admin" | "member";
  avatarColor: string | null;
  totpEnabled: boolean;
}

export function UserMenu({ user }: { user: ShellUser }) {
  const { theme, setTheme } = useTheme();
  const [pending, startTransition] = useTransition();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Account menu" className="rounded-full">
          <UserAvatar name={user.displayName} color={user.avatarColor} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            {user.displayName}
            <Badge variant="outline" className="h-4 px-1.5 text-[10px] capitalize">
              {user.role}
            </Badge>
          </span>
          <span className="truncate text-xs text-muted-foreground">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem asChild>
            <Link href="/settings">
              <Settings /> Settings
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href="/settings#security">
              <ShieldCheck /> Security {user.totpEnabled ? "" : "· enable 2FA"}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Moon /> Theme
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={theme ?? "dark"} onValueChange={setTheme}>
                <DropdownMenuRadioItem value="dark">
                  <Moon /> Dark
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="light">
                  <Sun /> Light
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="system">
                  <Monitor /> System
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={pending}
          onSelect={(e) => {
            e.preventDefault();
            startTransition(async () => {
              // A signed-out browser must stop getting this person's alerts (shared computers).
              const sub = await Promise.race([currentSubscription().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
              if (sub) {
                await unsubscribePushAction({ endpoint: sub.endpoint }).catch(() => null);
                await sub.unsubscribe().catch(() => false);
              }
              const res = await callAction(async () => {
                // eslint-disable-next-line no-restricted-syntax -- it answers with a redirect, never a result
                await logoutAction();
                return { ok: true, data: null };
              }, "No answer from the app, so you may still be signed in here. Try again when you're back online.");
              if (!res.ok) toast.error(res.error);
            });
          }}
        >
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
