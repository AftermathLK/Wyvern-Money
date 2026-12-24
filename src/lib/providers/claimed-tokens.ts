import { createHash } from "node:crypto";

/**
 * One-time setup tokens already exchanged (process memory, plain module). SimpleFIN gives the access URL once: when saving it fails
 * (the database is away for a moment), sending the same token again within half an hour gets the same answer instead of "already
 * claimed". Kept per person and forgotten once the connection is saved.
 */
export class ClaimedTokens {
  private readonly kept = new Map<string, { answer: Promise<string>; until: number }>();
  constructor(
    private readonly ttlMs = 30 * 60_000,
    private readonly max = 100,
    private readonly now: () => number = Date.now,
  ) {}

  private key(userId: string, token: string) {
    return createHash("sha256").update(`${userId}|${token.trim()}`).digest("hex");
  }

  /** The token's answer: the one it already gave this person, else what `exchange` gets. A failed exchange isn't kept. */
  claim(userId: string, token: string, exchange: () => Promise<string>): Promise<string> {
    const now = this.now();
    for (const [k, v] of this.kept) if (v.until <= now) this.kept.delete(k);
    const key = this.key(userId, token);
    const had = this.kept.get(key);
    if (had) return had.answer;
    while (this.kept.size >= this.max) this.kept.delete(this.kept.keys().next().value!);
    const answer = exchange();
    this.kept.set(key, { answer, until: now + this.ttlMs });
    answer.catch(() => {
      if (this.kept.get(key)?.answer === answer) this.kept.delete(key);
    });
    return answer;
  }

  /** The connection is saved: the answer isn't needed any more. */
  saved(userId: string, token: string) {
    this.kept.delete(this.key(userId, token));
  }
}
