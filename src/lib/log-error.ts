/**
 * What the server log keeps of an unexpected error (plain, cron-safe). A failed query's message and
 * properties carry its parameters (typed passwords, synced values, secrets on their way to being
 * encrypted), so they are left out: the query text itself is parameterized, and the driver's cause
 * says why it failed. Never log the error object itself where a query may have thrown.
 */
export function loggableError(err: unknown): Record<string, string> {
  if (!(err instanceof Error)) return { thrown: typeof err };
  const out: Record<string, string> = { name: err.name, message: withoutParams(err.message) };
  const cause = err.cause;
  if (cause instanceof Error) {
    out.cause = withoutParams(cause.message);
    const fields = cause as unknown as Record<string, unknown>;
    for (const key of ["code", "constraint_name", "table_name", "column_name"]) {
      if (typeof fields[key] === "string") out[key] = fields[key];
    }
  }
  const frames = err.stack?.split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 15);
  if (frames?.length) out.stack = frames.join("\n");
  return out;
}

/** A failed query somewhere in this error: Drizzle's names every parameter, PostgreSQL's own the clashing value (`detail`). */
function holdsValues(err: unknown): boolean {
  for (let e = err, depth = 0; e instanceof Error && depth < 6; e = e.cause, depth++) if ("params" in e || "detail" in e || /\nparams: /.test(e.message)) return true;
  return false;
}

/**
 * Called once at startup (`instrumentation.ts`). What a page, a sign-in form or a route throws without catching it is logged by Next as
 * it is, and a failed query's error lists its parameters: a typed email, a search, a new password's hash. Such an error is written as
 * `loggableError` says, from everywhere; any other stays whole.
 */
export function keepValuesOutOfTheLog(to: Pick<Console, "error" | "warn"> = console): void {
  for (const level of ["error", "warn"] as const) {
    const write = to[level].bind(to);
    to[level] = (...args: unknown[]) =>
      write(
        ...args.map((a) => {
          if (typeof a === "string") return a.replace(/\nparams: [\s\S]*/, "");
          if (!holdsValues(a)) return a;
          const digest = (a as { digest?: unknown }).digest;
          return { ...loggableError(a), ...(typeof digest === "string" ? { digest } : {}) };
        }),
      );
  }
}

function withoutParams(message: string): string {
  return message.replace(/\nparams: [\s\S]*$/, "").slice(0, 2000);
}
