/** What is running, and from when to look once more because something arrived meanwhile. */
export type Runs = Map<string, { again: Date | null }>;

/**
 * One run per key at a time. A call while one is running doesn't start a second, and isn't lost either: once the run is
 * done it goes again, from the earliest time asked for meanwhile (two banks syncing one after the other: the second one's
 * rows arrive while the model still answers about the first one's). `run` handles its own failures. Settles when nothing
 * is left to do; a joining call settles at once. Plain.
 */
export async function runOneAtATime(runs: Runs, key: string, since: Date, run: (since: Date) => Promise<void>): Promise<void> {
  const running = runs.get(key);
  if (running) {
    if (!running.again || since < running.again) running.again = since;
    return;
  }
  try {
    for (let from: Date | null = since; from; from = runs.get(key)?.again ?? null) {
      runs.set(key, { again: null });
      await run(from);
    }
  } finally {
    runs.delete(key);
  }
}
