/**
 * What kind of failure a `fetch` that never got an answer was (plain, cron-safe), so a message can say
 * what went wrong without repeating the server's or the network library's own text.
 */
export type FetchFailure = "timeout" | "redirect" | "dns" | "refused" | "tls" | "network";

export const FETCH_FAILURE_TEXT: Record<FetchFailure, string> = {
  timeout: "it took too long to answer",
  redirect: "it answered with a redirect, which isn't followed (check the address)",
  dns: "its host name couldn't be found",
  refused: "nothing answered at that address",
  tls: "its certificate couldn't be checked",
  network: "the connection failed",
};

export function fetchFailureKind(err: unknown): FetchFailure {
  if (!(err instanceof Error)) return "network";
  if (err.name === "TimeoutError" || err.name === "AbortError") return "timeout";
  const cause = err.cause as { message?: unknown; code?: unknown; errors?: { code?: unknown }[] } | undefined;
  const message = typeof cause?.message === "string" ? cause.message : "";
  if (/redirect/i.test(message)) return "redirect";
  const code = String(cause?.code ?? cause?.errors?.find((e) => e?.code)?.code ?? "");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
  if (code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return "refused";
  if (/^(ERR_TLS|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|ERR_SSL)/.test(code)) return "tls";
  return "network";
}
