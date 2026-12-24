/**
 * Next.js instrumentation hook: runs once per server process. Keeps query values out of the log, notes each connection's real address
 * (for the sign-in limit) and starts the in-process scheduler, on the Node runtime only (never during `next build`, never on the edge runtime).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { keepValuesOutOfTheLog } = await import("@/lib/log-error");
  keepValuesOutOfTheLog();
  const { notePeerAddresses } = await import("@/lib/http/peer-address");
  notePeerAddresses();
  const { startScheduler } = await import("@/lib/cron/scheduler");
  startScheduler();
}
