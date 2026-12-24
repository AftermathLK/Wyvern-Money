"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/dal";
import { JOB_NAMES, jobStatusFor, onlyOnePerson, runJob } from "@/lib/cron/scheduler";
import { runAction, UserFacingError } from "./result";

declare global {
  var __dmJobManualRuns: Map<string, number> | undefined;
}

/** Owner/admin: run a background job now (same code path and status record as the scheduler). */
export async function runJobNowAction(name: string) {
  return runAction(async () => {
    await requireRole(["owner", "admin"]);
    const job = z.enum(JOB_NAMES).parse(name);
    const runs = (globalThis.__dmJobManualRuns ??= new Map());
    if (Date.now() - (runs.get(job) ?? 0) < 15_000) throw new UserFacingError("That job just ran — give it a moment.");
    runs.set(job, Date.now());
    const status = await runJob(job);
    revalidatePath("/settings/system");
    return jobStatusFor(await onlyOnePerson(), status);
  });
}
