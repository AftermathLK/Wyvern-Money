import PostalMime from "postal-mime";
import { sha256Hex } from "@/lib/crypto";
import type { ISODate } from "@/lib/dates";
import type { AlertEmail } from "./parsers/types";
import { domainOf, type MailHeader } from "./sender";
import { htmlToText, normalizeText } from "./text";

/**
 * One raw email (RFC 822) decoded for the parsers (cron-safe). Attachments are never kept: bank
 * alerts carry their figures in the body.
 */
export interface DecodedEmail {
  /** sha256 of the Message-ID, else of the whole email: the same email never counts twice. */
  messageKey: string;
  headers: MailHeader[];
  sentAt: Date;
  /** Who it says it is from, its subject and day. */
  alert: Omit<AlertEmail, "text" | "htmlText">;
  /** With its text, read only when asked for: anybody can send an email, and most here are from nobody known. */
  read: () => AlertEmail;
}

const dayIn = (at: Date, timeZone: string): ISODate =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export async function decodeEmail(
  raw: Uint8Array | string,
  opts: { userId: string; receivedAt: Date; timeZone: string },
): Promise<DecodedEmail> {
  const email = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const messageId = email.messageId?.trim();
  const messageKey = sha256Hex(`${opts.userId}|${messageId || (typeof raw === "string" ? raw : Buffer.from(raw).toString("latin1"))}`);
  const sent = email.date ? new Date(email.date) : null;
  const sentAt = sent && !Number.isNaN(sent.getTime()) ? sent : opts.receivedAt;
  const fromAddress = email.from && "address" in email.from && email.from.address ? email.from.address.toLowerCase() : "";
  const alert = {
    fromAddress,
    fromDomain: domainOf(fromAddress) ?? "",
    subject: (email.subject ?? "").replace(/\s+/g, " ").trim(),
    sentOn: dayIn(sentAt, opts.timeZone),
  };
  return {
    messageKey,
    headers: email.headers.map((h) => ({ key: h.key, value: h.value })),
    sentAt,
    alert,
    read: () => ({ ...alert, text: normalizeText(email.text ?? ""), htmlText: email.html ? htmlToText(email.html) : "" }),
  };
}
