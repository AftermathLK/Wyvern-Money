import { useRef } from "react";
import type { ActionResult } from "@/lib/actions/result";
import { callAction, type CalledResult } from "@/lib/call-action";
import { randomId } from "@/lib/random-id";

const NOT_TWICE = "No answer from the app, so this may or may not be saved. Try again when you're back online: it won't be added twice.";

/**
 * For a form that adds something. Its save carries an id that stays the same until an answer comes, so pressing Save
 * again after a lost one finds what the first try saved (`runSave` on the server) instead of adding it a second time.
 */
export function useSaveOnce() {
  const id = useRef<string | null>(null);
  return async function saveOnce<T>(run: (saveId: string) => Promise<ActionResult<T>>): Promise<CalledResult<T>> {
    const saveId = (id.current ??= randomId());
    const res = await callAction(() => run(saveId), NOT_TWICE);
    if (res.ok || !res.lost) id.current = null;
    return res;
  };
}
