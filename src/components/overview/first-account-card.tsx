import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Above Overview's empty cards while there is no account to fill them. */
export function FirstAccountCard({ anywhere }: { anywhere: boolean }) {
  return (
    <Card className="mb-4 gap-4">
      <CardHeader>
        <CardTitle>{anywhere ? "Start with an account" : "No accounts in this scope"}</CardTitle>
        <CardDescription>
          {anywhere
            ? "Everything here comes from your accounts. Link a bank or brokerage, or add an account you keep by hand; statements and CSV files can be imported into either."
            : "All shows every account you can see."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild size="sm">
          <Link href="/accounts">Go to Accounts</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
