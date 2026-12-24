/** How long a save is remembered: longer than anyone keeps pressing Save after a lost answer. */
const KEEP_MS = 30 * 60_000;
const KEEP_MAX = 500;

interface Kept {
  /** What was sent (a hash of it). */
  input: string;
  done: Promise<unknown>;
  at: number;
}

export type SaveOutcome<T> = { kind: "new" | "again"; value: T } | { kind: "changed" };

/**
 * Saves already done, by the id their form gave them: the same save sent again gives the first one's answer (`again`),
 * one still running is waited for, and one that failed runs again. `changed`: the first try was saved, but this one says
 * something else, so nothing is done. In process memory (one app container): a restart forgets them.
 */
export class SaveOnce {
  private kept = new Map<string, Kept>();
  constructor(private now: () => number = Date.now) {}

  async run<T>(key: string, input: string, save: () => Promise<T>): Promise<SaveOutcome<T>> {
    for (const [k, v] of this.kept) if (this.now() - v.at > KEEP_MS || this.kept.size > KEEP_MAX) this.kept.delete(k);
    for (let first = this.kept.get(key); first; first = this.kept.get(key)) {
      const saved = await first.done.then(
        (value) => ({ value: value as T }),
        () => null,
      );
      if (saved) return first.input === input ? { kind: "again", value: saved.value } : { kind: "changed" };
      if (this.kept.get(key) === first) this.kept.delete(key);
    }
    const mine: Kept = { input, done: save(), at: this.now() };
    this.kept.set(key, mine);
    try {
      return { kind: "new", value: (await mine.done) as T };
    } catch (err) {
      if (this.kept.get(key) === mine) this.kept.delete(key);
      throw err;
    }
  }
}
