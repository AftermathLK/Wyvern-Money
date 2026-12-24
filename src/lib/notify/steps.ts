/** Running several independent parts of a job, so one that fails doesn't take the others with it (plain module). */

export interface Step {
  /** What it is, in words the jobs page can show. */
  name: string;
  run: () => Promise<unknown>;
}

/** Runs every step in turn, whatever the others do, and returns the names of those that failed. */
export async function runSteps(steps: Step[], onError: (name: string, err: unknown) => void): Promise<string[]> {
  const failed: string[] = [];
  for (const s of steps) {
    try {
      await s.run();
    } catch (err) {
      failed.push(s.name);
      onError(s.name, err);
    }
  }
  return failed;
}

/** What a person's daily routine has done: the day it all went well, or the day and the steps still to do. */
export type RoutineRun = string | { date: string; left: string[] };

/** The steps still to do on a day: all of them on a new day, else only those that failed. */
export function stepsLeft<T extends { name: string }>(run: RoutineRun | undefined, date: string, steps: T[]): T[] {
  if (run === date) return [];
  if (!run || typeof run === "string" || run.date !== date) return steps;
  return steps.filter((s) => run.left.includes(s.name));
}

/** Some parts of a job failed: which ones, and what the rest did. */
export class PartlyFailed extends Error {
  constructor(
    failed: string[],
    readonly summary: string,
  ) {
    super(`Failed: ${[...new Set(failed)].join(", ")} (the server log says why). The rest ran.`);
    this.name = "PartlyFailed";
  }
}

/** A job's summary; with failed parts it throws, so the jobs page shows the job as failed and which part it was. */
export function jobOutcome(summary: string, failed: string[]): string {
  if (!failed.length) return summary;
  throw new PartlyFailed(failed, summary);
}
