import type { TransactionStatus } from "@/lib/db/schema/enums";

/**
 * Whether a charge was announced before (plain module). A pending charge comes back under a new id when it posts, and that isn't
 * news; a second charge of the same amount is, and may be a double charge. What tells them apart is the row the earlier notice was
 * about: gone or still pending, it became this one; there and posted, it is another charge.
 */
export interface EarlierNotice {
  id: string;
  userId: string;
  transactionId: string | null;
  /** The row the notice was about, as it is now; null = it is gone. */
  row: { status: TransactionStatus; date: string } | null;
}

export interface Announcement {
  /** Who hasn't heard of this charge. */
  tell: string[];
  /** Notices that were about this very charge under its earlier id: they stand for it from now on, so each covers one charge only. */
  follow: string[];
  /** The day of the newest other charge of the same amount that somebody was told about. */
  sameAs: string | null;
}

/** `earlier`: the audience's notices about this account and amount, oldest first. */
export function announce(t: { id: string; status: TransactionStatus }, audience: string[], earlier: EarlierNotice[]): Announcement {
  const out: Announcement = { tell: [], follow: [], sameAs: null };
  for (const userId of audience) {
    const mine = earlier.filter((n) => n.userId === userId);
    if (mine.some((n) => n.transactionId === t.id)) continue;
    const before = mine.find((n) => !n.row) ?? (t.status === "pending" ? undefined : mine.find((n) => n.row?.status === "pending"));
    if (before) out.follow.push(before.id);
    else out.tell.push(userId);
  }
  for (const n of earlier) {
    if (n.row && n.transactionId !== t.id && !out.follow.includes(n.id) && (!out.sameAs || n.row.date > out.sameAs)) out.sameAs = n.row.date;
  }
  return out;
}
