import Link from "next/link";
import { LogoMark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <LogoMark className="size-12 opacity-80" />
        <div>
          <h1 className="text-lg font-semibold">Nothing in the hoard here</h1>
          <p className="mt-1 text-sm text-muted-foreground">That page doesn’t exist or you don’t have access to it.</p>
        </div>
        <Button asChild size="sm">
          <Link href="/overview">Back to Wyvern Money</Link>
        </Button>
      </div>
    </div>
  );
}
