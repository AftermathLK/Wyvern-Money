import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { AuthorizationError } from "@/lib/auth/dal";
import { EncryptionKeyError } from "@/lib/crypto";
import { isLockedError } from "@/lib/db/actor";
import { loggableError } from "@/lib/log-error";
import { MoneyError } from "@/lib/money";
import { plainIssue } from "@/lib/plain-issue";

export type ActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };

export class UserFacingError extends Error {}

export const ok = <T>(data: T): ActionResult<T> => ({ ok: true, data });
export const fail = (error: string): ActionResult<never> => ({ ok: false, error });

/** Wrap a server-action body: known errors become `{ ok: false }`, Next redirects pass through. */
export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return ok(await fn());
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof AuthorizationError || err instanceof UserFacingError || err instanceof MoneyError || err instanceof EncryptionKeyError) {
      return fail(err.message);
    }
    // The database's lock guard: a path that should have refused first. Said plainly, nothing changed.
    if (isLockedError(err)) {
      return fail("That would change a transaction in a locked statement, so nothing was changed. Unlock the statement first.");
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return fail(first ? plainIssue(first) : "That couldn't be read. Reload the page and try again.");
    }
    const ref = crypto.randomUUID();
    // The person sees a reference only; the server log has it with the error (no query parameters).
    console.error("[action] unexpected failure", { ref, ...loggableError(err) });
    return fail(`Something went wrong. Reference ${ref}.`);
  }
}

/** Form-state shape for useActionState-driven forms. */
export interface FormState {
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
  values?: Record<string, string>;
  success?: string;
}
