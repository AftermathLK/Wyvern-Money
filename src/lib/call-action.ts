import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import type { ActionResult, FormState } from "@/lib/actions/result";

const UPDATED = "The app was updated while this page was open, so this wasn't saved. Copy what you typed, reload the page and save it again.";
export const NO_ANSWER = "No answer from the app, so this may or may not be saved. Try again when you're back online.";
/** For a call that only looks something up. */
export const NO_ANSWER_READ = "No answer from the app. Try again when you're back online.";
/** Sent to the window when a save got no answer: the page may be out of date (`ReadAgainOnClose`). */
export const NO_ANSWER_EVENT = "dm:no-answer";

/** `lost`: no answer came back (the server may have done it all the same), or this page is older than the app (it did nothing). */
export type CalledResult<T> = { ok: true; data: T } | { ok: false; error: string; lost?: "no-answer" | "updated" };

/**
 * Calls a server action from the browser; every call in a component goes through it (a lint rule checks). When no answer
 * comes back (the connection dropped, the app is restarting) the call throws, which would replace the whole page and lose
 * what was typed: it becomes an ordinary error with `noAnswer` as its text instead. The server may have saved it all the
 * same, so `noAnswer` says what trying again does. Redirects (signed out) pass through.
 */
export async function callAction<T>(run: () => Promise<ActionResult<T>>, noAnswer: string = NO_ANSWER): Promise<CalledResult<T>> {
  try {
    return await run();
  } catch (err) {
    unstable_rethrow(err);
    if (unstable_isUnrecognizedActionError(err)) return { ok: false, error: UPDATED, lost: "updated" };
    if (noAnswer !== NO_ANSWER_READ && typeof window !== "undefined") window.dispatchEvent(new Event(NO_ANSWER_EVENT));
    return { ok: false, error: noAnswer, lost: "no-answer" };
  }
}

type FormAction = (state: FormState, form: FormData) => Promise<FormState>;

/** The same for a `useActionState` form: no answer shows as the form's error, with the fields named in `keep` as typed. */
export function formAction(action: FormAction, keep: string[]): FormAction {
  return async (state, form) => {
    try {
      return await action(state, form);
    } catch (err) {
      unstable_rethrow(err);
      const values = Object.fromEntries(keep.map((k) => [k, String(form.get(k) ?? "")]));
      return { error: unstable_isUnrecognizedActionError(err) ? "The app was just updated. Reload the page and try again." : NO_ANSWER_READ, values };
    }
  };
}
