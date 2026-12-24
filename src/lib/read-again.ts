import { NO_ANSWER_EVENT, type CalledResult } from "@/lib/call-action";

const OPEN_FORM = "[data-slot=dialog-content],[data-slot=alert-dialog-content],[data-slot=sheet-content]";
const TRY_EVERY_MS = 3000;
const TRIES = 40;

interface Router {
  refresh: () => void;
}

/**
 * Refreshes the page once the app answers. `router.refresh()` while it can't be reached makes the browser load the page
 * anew, which fails and leaves its error page; after an update it reloads the page too, so it never runs while something
 * is being typed: an open form takes over (`ReadAgainOnClose`).
 */
export async function readAgainWhenBack(router: Router): Promise<void> {
  for (let i = 0; i < TRIES; i++) {
    const back = await fetch("/api/health", { cache: "no-store" }).then(
      (r) => r.ok,
      () => false,
    );
    if (back && document.querySelector(OPEN_FORM)) return void window.dispatchEvent(new Event(NO_ANSWER_EVENT));
    if (back && !document.activeElement?.matches("input, textarea")) return router.refresh();
    await new Promise((r) => setTimeout(r, TRY_EVERY_MS));
  }
}

/** After a call, whatever came of it: shows the page as it is now, or as soon as the app answers again. */
export function readAgain(router: Router, res: CalledResult<unknown>): void {
  if (res.ok || !res.lost) router.refresh();
  else if (res.lost === "no-answer") void readAgainWhenBack(router);
}
