"use client";

import { RotateCcw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 rounded-2xl border border-hairline bg-card p-8 text-center">
      <TriangleAlert className="size-8 text-warning" />
      <div>
        <h1 className="font-semibold">Something went wrong</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The page couldn’t load. Your data is safe.{error.digest && <span className="num"> Reference {error.digest}.</span>}
        </p>
      </div>
      <Button size="sm" onClick={reset}>
        <RotateCcw /> Try again
      </Button>
    </div>
  );
}
