"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { NO_ANSWER_EVENT } from "@/lib/call-action";
import { readAgainWhenBack } from "@/lib/read-again";

/**
 * Inside every dialog: closing one after a save got no answer reads the page again. The save may have worked, and a list
 * that doesn't show it would get it typed in a second time.
 */
export function ReadAgainOnClose() {
  const router = useRouter();
  useEffect(() => {
    let lost = false;
    const note = () => {
      lost = true;
    };
    window.addEventListener(NO_ANSWER_EVENT, note);
    return () => {
      window.removeEventListener(NO_ANSWER_EVENT, note);
      if (lost) void readAgainWhenBack(router);
    };
  }, [router]);
  return null;
}
