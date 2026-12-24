"use server";

import { and, desc, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, getHousehold, requireSession, type AuthContext } from "@/lib/auth/dal";
import { decryptString, encryptString } from "@/lib/crypto";
import { depositSplitOf, earningsOf, figuresOf, figureValues, ownPaystub } from "@/lib/data/paystubs";
import { addDays, formatDateLong, isISODate, todayISO, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { paperlessLinks, paystubs } from "@/lib/db/schema";
import { knownEmployerName, samePaystub, sameStubReadAgain, type StubPeriod } from "@/lib/finance/paystubs";
import { earningsAddUp, parsePaystub, PAYSTUB_FIELDS, paystubLinesFromText, unaccountedCents, type ParsedPaystub } from "@/lib/import/paystub";
import { formatCents } from "@/lib/money";
import { paperlessTokenAad } from "@/lib/paperless/aad";
import { mayUsePaperless, NOT_ALLOWED_PAPERLESS, paperlessServer } from "@/lib/paperless/address";
import { allowPaperlessServer } from "@/lib/paperless/allowed";
import { findTag, getTaggedDocument, listTaggedDocuments, normalizeBaseUrl, PaperlessError, type PaperlessDocument } from "@/lib/paperless/client";
import { runAction, UserFacingError } from "./result";

/**
 * Paystubs and the Paperless link. Both belong to the person who added them: nobody else in the
 * household can read, change or delete them, whatever their role (another person's is "unknown").
 * Only figures are stored; a PDF is read in the browser and Paperless's OCR text is read here and
 * dropped. Paystubs never go to the AI categorizer.
 */

const MAX_CENTS = 100_000_000_000; // $1 billion
const isoDate = z.string().refine(isISODate, "Not a date");
const figure = z.object({
  current: z.number().int().min(0).max(MAX_CENTS).nullable(),
  ytd: z.number().int().min(0).max(MAX_CENTS).nullable(),
});
const SOURCE_REF_RE = /^(file:[0-9a-f]{64}|paperless:\d{1,12})$/;

const decimal = z.string().regex(/^\d{1,7}\.\d{1,6}$/);
const signed = z.number().int().min(-MAX_CENTS).max(MAX_CENTS).nullable();
/** The earnings box's lines, as the reader keeps them. */
const earningsSchema = z
  .array(z.object({ label: z.string().trim().min(1).max(60), hours: decimal.nullable(), rate: decimal.nullable(), cents: signed, ytd: signed, untaxed: z.boolean() }))
  .max(40);

function done() {
  revalidatePath("/taxes/paystubs");
  revalidatePath("/taxes/pay-history");
  revalidatePath("/taxes/contributions");
  revalidatePath("/taxes");
}

const saveSchema = z.object({
  /** Editing one of the caller's own stubs; absent to add one. */
  id: z.uuid().optional(),
  employer: z.string().trim().min(1, "Add the employer's name.").max(120),
  payDate: isoDate,
  periodStart: isoDate.nullable(),
  periodEnd: isoDate.nullable(),
  /** `file:<sha256>` for an uploaded PDF, `paperless:<id>` for a Paperless document, null when typed in. */
  sourceRef: z.string().regex(SOURCE_REF_RE).nullable(),
  title: z.string().trim().max(200).nullable(),
  figures: z.record(z.enum(PAYSTUB_FIELDS), figure),
  /** Where the net pay went, when it was split between accounts (empty: one deposit). */
  deposits: z
    .array(z.object({ last4: z.string().regex(/^\d{2,4}$/, "Up to four digits of the account.").nullable(), cents: z.number().int().min(1).max(MAX_CENTS) }))
    .max(8)
    .default([]),
  /** The earnings lines of a stub that was read; absent when it was typed in or edited by hand. */
  earnings: earningsSchema.optional(),
});

/** Add a reviewed paystub (or save changes to one of the caller's own). */
export async function savePaystubAction(input: z.input<typeof saveSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = saveSchema.parse(input);
    const household = await getHousehold(auth.user.householdId);
    const today = todayISO(household.timezone);
    if (d.payDate > addDays(today, 31)) throw new UserFacingError("The pay date is more than a month away.");
    if (d.payDate < "1990-01-01") throw new UserFacingError("The pay date is too far back.");
    if (d.periodStart && d.periodEnd && d.periodStart > d.periodEnd) throw new UserFacingError("The pay period ends before it starts.");
    if (d.figures.gross.current === null && d.figures.net.current === null) throw new UserFacingError("Add at least the gross or net pay.");

    const existing = d.id ? await ownPaystub(auth, d.id) : null;
    if (d.id && !existing) throw new AuthorizationError("Unknown paystub.");

    // The same document twice, or the same pay (date, net, gross) from another file or Paperless:
    // the employer's name doesn't count, a PDF and Paperless may name it differently.
    const mine = await db
      .select({ id: paystubs.id, employer: paystubs.employer, payDate: paystubs.payDate, net: paystubs.netCents, gross: paystubs.grossCents })
      .from(paystubs)
      .where(and(eq(paystubs.ownerUserId, auth.user.id), eq(paystubs.payDate, d.payDate)));
    const others = mine.filter((r) => r.id !== existing?.id);
    if (!existing && d.sourceRef && (await db.query.paystubs.findFirst({ where: and(eq(paystubs.ownerUserId, auth.user.id), eq(paystubs.sourceRef, d.sourceRef)) }))) {
      throw new UserFacingError("This paystub was already added.");
    }
    const twin = others.find((r) => samePaystub(r, { payDate: d.payDate, net: d.figures.net.current, gross: d.figures.gross.current }));
    if (twin) {
      throw new UserFacingError(`You already have this paystub: ${twin.employer}, paid ${formatDateLong(d.payDate as ISODate)}, net pay ${formatCents(twin.net ?? 0, { currency: household.baseCurrency })}.`);
    }

    // Kept only while they come to the gross pay saved: they explain it.
    const earnings = d.earnings?.length ? d.earnings : existing ? earningsOf(existing) : [];
    const values = {
      employer: d.employer,
      payDate: d.payDate,
      periodStart: d.periodStart,
      periodEnd: d.periodEnd,
      title: d.title || null,
      ...figureValues(d.figures),
      depositSplit: d.deposits.length ? d.deposits : null,
      earnings: earningsAddUp(earnings, d.figures) ? earnings : null,
      addsUp: unaccountedCents(d.figures) === 0,
      updatedAt: new Date(),
    };
    if (existing) {
      await db.update(paystubs).set(values).where(eq(paystubs.id, existing.id));
      done();
      return { id: existing.id };
    }
    const source = d.sourceRef?.startsWith("paperless:") ? "paperless" : d.sourceRef ? "upload" : "manual";
    const [row] = await db
      .insert(paystubs)
      .values({ householdId: auth.user.householdId, ownerUserId: auth.user.id, source, sourceRef: d.sourceRef, ...values })
      .onConflictDoNothing()
      .returning({ id: paystubs.id });
    if (!row) throw new UserFacingError("This paystub was already added.");
    done();
    return { id: row.id };
  });
}

const addEarningsSchema = z.object({ items: z.array(z.object({ id: z.uuid(), earnings: earningsSchema.min(1) })).min(1).max(1000) });

/**
 * Earnings lines for the caller's own stubs saved before those were kept, read again from their
 * PDFs. Nothing else changes: a stub that has its lines, or whose gross pay they don't come to, is left alone.
 */
export async function addEarningsAction(input: z.input<typeof addEarningsSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const { items } = addEarningsSchema.parse(input);
    let added = 0;
    for (const item of items) {
      const row = await ownPaystub(auth, item.id);
      if (!row || earningsOf(row).length || !earningsAddUp(item.earnings, figuresOf(row))) continue;
      await db
        .update(paystubs)
        .set({ earnings: item.earnings, updatedAt: new Date() })
        .where(and(eq(paystubs.id, row.id), eq(paystubs.ownerUserId, auth.user.id), isNull(paystubs.earnings)));
      added++;
    }
    if (added) done();
    return { added };
  });
}

export async function deletePaystubAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const row = await ownPaystub(auth, id);
    if (!row) throw new AuthorizationError("Unknown paystub.");
    await db.delete(paystubs).where(eq(paystubs.id, row.id));
    done();
    return null;
  });
}

/* ------------------------------------------------------------------------------------------------ */
/* Paperless                                                                                        */
/* ------------------------------------------------------------------------------------------------ */

const linkSchema = z.object({
  baseUrl: z.string().max(300),
  tagName: z.string().trim().min(1, "Add the tag's name.").max(100),
  /** Required the first time; left empty later to keep the saved one. */
  token: z.string().trim().max(200).optional(),
});

function paperlessFailure(e: unknown): never {
  if (e instanceof PaperlessError) throw new UserFacingError(e.message);
  throw e;
}

/** Refused before anything is sent when the household hasn't allowed that server (`mayUsePaperless`). */
async function requireAllowedPaperless(auth: AuthContext, baseUrl: string) {
  const { paperlessAddresses } = await getHousehold(auth.user.householdId);
  if (!mayUsePaperless(auth.user.role, baseUrl, paperlessAddresses)) throw new UserFacingError(NOT_ALLOWED_PAPERLESS);
}

/** Link (or change) the caller's own Paperless: checked against Paperless before it's saved. */
export async function savePaperlessLinkAction(input: z.input<typeof linkSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = linkSchema.parse(input);
    let baseUrl: string;
    try {
      baseUrl = normalizeBaseUrl(d.baseUrl);
    } catch (e) {
      paperlessFailure(e);
    }
    await requireAllowedPaperless(auth, baseUrl);
    const existing = await db.query.paperlessLinks.findFirst({ where: eq(paperlessLinks.userId, auth.user.id) });
    const aad = paperlessTokenAad(auth.user.id);
    const token = d.token || (existing ? savedToken(existing) : "");
    if (!token) throw new UserFacingError("Add the API token from Paperless (Profile → API Auth Token).");
    if (existing && !d.token && existing.baseUrl !== baseUrl) {
      throw new UserFacingError("Enter the token again when changing the address, so it only goes where you meant it to.");
    }
    await findTag(baseUrl, token, d.tagName).catch(paperlessFailure);
    const values = { baseUrl, tagName: d.tagName, encryptedToken: encryptString(token, aad), updatedAt: new Date() };
    await db.transaction(async (tx) => {
      // An owner or admin vouches for the server by using it, so members may link theirs there too.
      if (auth.user.role !== "member") await allowPaperlessServer(tx, auth.user.householdId, paperlessServer(baseUrl));
      await tx
        .insert(paperlessLinks)
        .values({ userId: auth.user.id, householdId: auth.user.householdId, ...values })
        .onConflictDoUpdate({ target: paperlessLinks.userId, set: values });
    });
    done();
    return { baseUrl, tagName: d.tagName };
  });
}

export async function removePaperlessLinkAction() {
  return runAction(async () => {
    const auth = await requireSession();
    await db.delete(paperlessLinks).where(eq(paperlessLinks.userId, auth.user.id));
    done();
    return null;
  });
}

export interface PaperlessDraft {
  sourceRef: string;
  title: string;
  /** The document's date in Paperless. */
  created: string | null;
  parsed: ParsedPaystub;
}

const CHECK_LIMIT = 20;

/** A link's token, or the way out when this server's encryption key has changed since it was saved. */
function savedToken(link: typeof paperlessLinks.$inferSelect): string {
  try {
    return decryptString(link.encryptedToken, paperlessTokenAad(link.userId));
  } catch {
    throw new UserFacingError("This server can't read the saved Paperless token any more. Enter it again.");
  }
}

/** The caller's own Paperless link and its token (decrypted here, never sent on), while its server is still allowed. */
async function ownLink(auth: AuthContext) {
  const link = await db.query.paperlessLinks.findFirst({ where: eq(paperlessLinks.userId, auth.user.id) });
  if (!link) throw new UserFacingError("Link your Paperless first.");
  await requireAllowedPaperless(auth, link.baseUrl);
  return { link, token: savedToken(link) };
}

const periodOf = (p: ParsedPaystub): StubPeriod => ({
  periodStart: p.periodStart,
  periodEnd: p.periodEnd,
  gross: p.figures.gross.current,
  grossYtd: p.figures.gross.ytd,
  untaxed: p.figures.untaxed.current,
});

/** A Paperless document read as a paystub: its correspondent (or a name you already use) as the employer. */
function draftOf(doc: PaperlessDocument, knownEmployers: readonly string[]): PaperlessDraft {
  const parsed = parsePaystub(paystubLinesFromText(doc.content));
  const employer = doc.correspondent?.slice(0, 120) || parsed.employer;
  parsed.employer = employer ? knownEmployerName(employer, knownEmployers) : null;
  // Paperless dates a document by the first date on it, often the pay period's start: it's only
  // taken for the pay date when the period was over (else the person types it in).
  if (!parsed.payDate && doc.created && (!parsed.periodEnd || doc.created >= addDays(parsed.periodEnd, -3))) parsed.payDate = doc.created as ISODate;
  return { sourceRef: `paperless:${doc.id}`, title: doc.title, created: doc.created, parsed };
}

/**
 * Paystubs in the caller's Paperless not added yet, read for review: the figures go back to the
 * browser, nothing is stored until the person saves each one. The OCR text itself never leaves here.
 * A document that is a copy of a stub already added (an uploaded PDF, another scan: same pay date
 * and net pay, or the same pay period and gross read differently) or of another document in this
 * check is left out and counted.
 */
export async function checkPaperlessAction() {
  return runAction(async () => {
    const auth = await requireSession();
    const { link, token } = await ownLink(auth);
    const mine = await db
      .select({
        ref: paystubs.sourceRef,
        employer: paystubs.employer,
        payDate: paystubs.payDate,
        net: paystubs.netCents,
        gross: paystubs.grossCents,
        periodStart: paystubs.periodStart,
        periodEnd: paystubs.periodEnd,
        grossYtd: paystubs.ytdGrossCents,
        untaxed: paystubs.untaxedCents,
      })
      .from(paystubs)
      .where(eq(paystubs.ownerUserId, auth.user.id))
      .orderBy(desc(paystubs.payDate));
    const skip = new Set(
      mine
        .filter((k) => k.ref?.startsWith("paperless:"))
        .map((k) => Number(k.ref!.slice("paperless:".length)))
        .filter((n) => Number.isInteger(n)),
    );
    const employers = mine.map((m) => m.employer);
    const drafts: PaperlessDraft[] = [];
    let copies = 0;
    const accept = (doc: PaperlessDocument) => {
      const draft = draftOf(doc, employers);
      const f = draft.parsed.figures;
      const key = { payDate: draft.parsed.payDate, net: f.net.current, gross: f.gross.current };
      const twin =
        mine.some((m) => samePaystub(key, m) || sameStubReadAgain(periodOf(draft.parsed), m)) ||
        drafts.some((o) => samePaystub(key, { payDate: o.parsed.payDate, net: o.parsed.figures.net.current, gross: o.parsed.figures.gross.current }));
      if (twin) {
        copies++;
        return false;
      }
      drafts.push(draft);
      return true;
    };
    const docs = await listTaggedDocuments(link.baseUrl, token, link.tagName, { skip, limit: CHECK_LIMIT, accept }).catch(paperlessFailure);
    await db.update(paperlessLinks).set({ lastCheckedAt: new Date() }).where(eq(paperlessLinks.userId, auth.user.id));
    return { drafts, more: docs.length >= CHECK_LIMIT, copies };
  });
}

/** Read one of the caller's Paperless paystubs again (the reader improves): for review, nothing saved. */
export async function rereadPaperlessAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const row = await ownPaystub(auth, z.uuid().parse(input.id));
    if (!row) throw new AuthorizationError("Unknown paystub.");
    const docId = row.sourceRef?.startsWith("paperless:") ? Number(row.sourceRef.slice("paperless:".length)) : Number.NaN;
    if (!Number.isInteger(docId)) throw new UserFacingError("This paystub didn't come from Paperless.");
    const { link, token } = await ownLink(auth);
    const doc = await getTaggedDocument(link.baseUrl, token, link.tagName, docId).catch(paperlessFailure);
    if (!doc) throw new UserFacingError(`Paperless no longer has this document with the "${link.tagName}" tag.`);
    const draft = draftOf(doc, [row.employer]);
    return { ...draft, savedDeposits: depositSplitOf(row) };
  });
}
