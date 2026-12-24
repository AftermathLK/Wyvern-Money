/**
 * Two-factor setups under way (plain module): the new secret between "scan this" and the first right code. It is made only
 * after the password, so it stays with the session that gave it, in this process's memory, until a code confirms it; only then
 * is it stored. A restart in between means starting again.
 */
export const TOTP_SETUP_TTL_MS = 15 * 60 * 1000;
export const TOTP_SETUP_TRIES = 10;

export class TotpSetups {
  private readonly items = new Map<string, { sessionId: string; secret: string; expiresAt: number; wrong: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** One per person: starting again replaces the last one. */
  start(userId: string, sessionId: string, secret: string): void {
    const now = this.now();
    for (const [id, s] of this.items) if (s.expiresAt <= now) this.items.delete(id);
    this.items.set(userId, { sessionId, secret, expiresAt: now + TOTP_SETUP_TTL_MS, wrong: 0 });
  }

  secretFor(userId: string, sessionId: string): string | null {
    const s = this.items.get(userId);
    return s && s.sessionId === sessionId && s.expiresAt > this.now() ? s.secret : null;
  }

  /** A code that didn't match; false once there were too many and the setup is over. */
  wrongCode(userId: string): boolean {
    const s = this.items.get(userId);
    if (!s) return false;
    s.wrong++;
    if (s.wrong < TOTP_SETUP_TRIES) return true;
    this.items.delete(userId);
    return false;
  }

  finish(userId: string): void {
    this.items.delete(userId);
  }
}
