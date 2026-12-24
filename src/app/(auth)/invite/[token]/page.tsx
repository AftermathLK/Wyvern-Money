import type { Metadata } from "next";
import Link from "next/link";
import { LinkIcon } from "lucide-react";
import { InviteForm } from "@/components/auth/invite-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { resolveInvite } from "@/lib/data/invites";

export const metadata: Metadata = { title: "Join household", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/** Public: the invite token in the URL is the credential. Invalid, used and expired links look the same. */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await resolveInvite(token);
  if (!invite) {
    return (
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <LinkIcon className="size-4" /> Invite link not valid
          </CardTitle>
          <CardDescription>It may have expired or already been used. Ask a household admin for a new link.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline" className="w-full">
            <Link href="/login">Go to sign in</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }
  return (
    <InviteForm
      token={token}
      householdName={invite.householdName}
      inviter={invite.inviter}
      role={invite.role}
      email={invite.email}
      expiresAt={invite.expiresAt.toISOString()}
    />
  );
}
