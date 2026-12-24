import { ImapFlow, type ImapFlowError, type ImapFlowOptions } from "imapflow";
import { guardedLookup, REFUSED_ADDRESS, refuseTypedAddress } from "@/lib/http/destination";

/**
 * Reads new mail from a person's alerts inbox over IMAP (cron-safe). Read-only: the mailbox is
 * opened with EXAMINE, so nothing is marked read, moved or deleted, and nothing is ever sent.
 * TLS is required (port 993, or STARTTLS on 143) with a valid certificate, so the password never
 * crosses the network in the clear. The server may be anywhere but this machine itself, and on a private network only for an
 * owner or admin (`allowLocal`), so nobody else can use it to look around the home network. Errors come back as a kind, never
 * the server's own text.
 */

export const IMAP_PORTS = [993, 143] as const;
/** First look at a mailbox (or after it was rebuilt): mail from this many days back. */
export const FIRST_LOOK_DAYS = 60;
/** Emails read per check; the rest wait for the next one. */
export const MAX_PER_CHECK = 200;
/** Bank alerts are small; anything bigger (attachments) is skipped unread. */
export const MAX_EMAIL_BYTES = 2 * 1024 * 1024;

export type MailErrorKind = "auth" | "tls" | "network" | "mailbox" | "address" | "other";

export class MailError extends Error {
  constructor(
    readonly kind: MailErrorKind,
    message = MAIL_ERROR_TEXT[kind],
  ) {
    super(message);
    this.name = "MailError";
  }
}

/** What a person is told for each kind (the server's own words are never shown or stored). */
export const MAIL_ERROR_TEXT: Record<MailErrorKind, string> = {
  auth: "The mail server refused the sign-in. Check the address and the app password.",
  tls: "Couldn't open a secure connection to the mail server (TLS). Check the server name and port.",
  network: "Couldn't reach the mail server. Check the server name and port, or try again later.",
  mailbox: "That folder doesn't exist in the mailbox.",
  address: "That mail server is on a private network, which only an owner or admin can link, or it is this server itself.",
  other: "The mail server answered in a way Wyvern Money didn't expect.",
};

export interface MailboxSettings {
  host: string;
  port: number;
  username: string;
  password: string;
  mailbox: string;
  /** Whether it may be on a private network (`mayUseLocalMail`). */
  allowLocal: boolean;
}

/** Reaching into the home network from this server is an owner's or admin's decision. */
export const mayUseLocalMail = (role: "owner" | "admin" | "member"): boolean => role !== "member";

export interface MailCursor {
  uidValidity: string | null;
  lastUid: number;
}

export interface FetchedMail {
  uid: number;
  /** When the server received it. */
  receivedAt: Date;
  /** The raw email, or null when it was too big to read or the server didn't send it (`missing`). */
  raw: Buffer | null;
  /** Small enough to read, but the server sent no contents, twice. */
  missing?: boolean;
}

export interface MailBatch {
  uidValidity: string;
  /** Oldest first. */
  messages: FetchedMail[];
  /** The cursor after these messages. */
  lastUid: number;
  /** More mail is waiting past this batch. */
  more: boolean;
}

/** Where mail comes from: the IMAP reader, or a stub in tests. */
export interface MailSource {
  fetchNew(cursor: MailCursor, opts?: { now?: Date; limit?: number }): Promise<MailBatch>;
  /** Sign in and open the folder, nothing else (checking settings before saving them). */
  verify(): Promise<void>;
}

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "NoConnection",
  "EConnectionClosed",
  "ClosedAfterConnectText",
  "ClosedAfterConnectTLS",
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "ETIMEOUT",
  "ETHROTTLE",
]);

/** An error from imapflow, the socket or TLS, as a kind. */
export function mailErrorKind(err: unknown): MailErrorKind {
  if (err instanceof MailError) return err.kind;
  const e = (err ?? {}) as ImapFlowError & { code?: string };
  if (e.authenticationFailed || e.serverResponseCode === "AUTHENTICATIONFAILED" || e.serverResponseCode === "AUTHORIZATIONFAILED") return "auth";
  if (e.mailboxMissing || e.serverResponseCode === "NONEXISTENT" || e.code === "NotFound") return "mailbox";
  const code = e.code ?? "";
  if (code === REFUSED_ADDRESS) return "address";
  if (e.tlsFailed || code.startsWith("ERR_TLS") || code.startsWith("ERR_SSL") || /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|STARTTLS/i.test(code)) return "tls";
  if (NETWORK_CODES.has(code)) return "network";
  return "other";
}

function client(s: MailboxSettings) {
  if (!(IMAP_PORTS as readonly number[]).includes(s.port)) throw new MailError("network", "Use port 993 (or 143 with STARTTLS).");
  refuseTypedAddress(s.host, s.allowLocal);
  return new ImapFlow({
    host: s.host,
    port: s.port,
    secure: s.port === 993,
    // Port 143 must upgrade to TLS before the password is sent; a server that can't is refused.
    doSTARTTLS: s.port === 143 ? true : undefined,
    auth: { user: s.username, pass: s.password },
    // imapflow hands these to net.connect and tls.connect alike, `lookup` included.
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2", lookup: guardedLookup(s.allowLocal) } as NonNullable<ImapFlowOptions["tls"]>,
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    clientInfo: { name: "Wyvern Money" },
  });
}

async function withMailbox<T>(s: MailboxSettings, fn: (c: ImapFlow, box: { uidValidity: string; uidNext: number }) => Promise<T>): Promise<T> {
  const c = client(s);
  // A dropped connection is reported here as well as by the command that failed: keep it quiet.
  c.on("error", () => {});
  try {
    await c.connect();
    const lock = await c.getMailboxLock(s.mailbox, { readOnly: true, acquireTimeout: 30_000 });
    try {
      const box = c.mailbox;
      if (!box) throw new MailError("mailbox");
      return await fn(c, { uidValidity: String(box.uidValidity), uidNext: Number(box.uidNext) || 1 });
    } finally {
      lock.release();
    }
  } catch (err) {
    throw err instanceof MailError ? err : new MailError(mailErrorKind(err));
  } finally {
    await c.logout().catch(() => c.close());
  }
}

/**
 * What a search found. The library answers `false` when the server refused it, which isn't "nothing new": the read position would
 * move past emails nobody has read. Such a check fails, and the next one asks again from the same place.
 */
export function foundUids(answer: unknown): number[] {
  if (!Array.isArray(answer)) throw new MailError("network", "The mail server couldn't search the folder just now. It is asked again at the next check.");
  return answer as number[];
}

export function imapSource(s: MailboxSettings): MailSource {
  return {
    verify: () => withMailbox(s, async () => {}),

    fetchNew: (cursor, opts = {}) =>
      withMailbox(s, async (c, { uidValidity, uidNext }) => {
        const limit = opts.limit ?? MAX_PER_CHECK;
        const now = opts.now ?? new Date();
        const continuing = cursor.uidValidity === uidValidity && cursor.lastUid > 0;
        const found = continuing
          ? await c.search({ uid: `${cursor.lastUid + 1}:*` }, { uid: true })
          : await c.search({ since: new Date(now.getTime() - FIRST_LOOK_DAYS * 86_400_000) }, { uid: true });
        // "n:*" answers with the newest message even when it is older than n: keep only new ones.
        const uids = [...new Set(foundUids(found))].filter((u) => !continuing || u > cursor.lastUid).sort((a, b) => a - b);
        const batch = uids.slice(0, limit);
        // Nothing new: carry on from the newest message there is, so the next check only asks for newer.
        const lastUid = batch.length ? batch[batch.length - 1] : Math.max(continuing ? cursor.lastUid : 0, uidNext - 1);
        if (!batch.length) return { uidValidity, messages: [], lastUid, more: false };

        const meta = await c.fetchAll(batch.join(","), { uid: true, size: true, internalDate: true }, { uid: true });
        const small = meta.filter((m) => (m.size ?? 0) <= MAX_EMAIL_BYTES).map((m) => m.uid);
        const sources = new Map<number, Buffer>();
        if (small.length) {
          for (const m of await c.fetchAll(small.join(","), { uid: true, source: true }, { uid: true })) {
            if (m.source) sources.set(m.uid, m.source);
          }
          // Asked once more on its own; a body still missing is passed on as `missing` (recorded as
          // unreadable), so one email the server won't send can't stop every later check.
          for (const uid of small.filter((u) => !sources.has(u))) {
            const one = await c.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
            if (one && one.source) sources.set(uid, one.source);
          }
        }
        const smallSet = new Set(small);
        const messages = meta
          .map((m) => ({
            uid: m.uid,
            receivedAt: m.internalDate ? new Date(m.internalDate) : now,
            raw: sources.get(m.uid) ?? null,
            ...(smallSet.has(m.uid) && !sources.has(m.uid) ? { missing: true } : {}),
          }))
          .sort((a, b) => a.uid - b.uid);
        return { uidValidity, messages, lastUid, more: uids.length > batch.length };
      }),
  };
}
