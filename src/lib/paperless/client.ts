import "server-only";
import { z } from "zod";

/**
 * A small Paperless-ngx client: read-only, server to server. Only two kinds of request are made, under
 * the person's own base URL: find the tag by name, then list the documents carrying it (id, title,
 * created date, correspondent, OCR text), all of them or one by id. Files are never downloaded. The
 * API token goes only in the Authorization header; redirects aren't followed (they would carry it
 * elsewhere). Failures are reported by kind and status code only, never with the server's own text.
 */

const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 25;
const MAX_PAGES = 10;

export class PaperlessError extends Error {
  constructor(
    message: string,
    readonly kind: "address" | "unreachable" | "auth" | "tag" | "response",
  ) {
    super(message);
  }
}

/** A base URL a person may link: http(s), no user name or password in it, no query; trailing slash dropped. */
export function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PaperlessError("That isn't a web address (e.g. http://192.168.1.10:8000).", "address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new PaperlessError("The address must start with http:// or https://.", "address");
  if (url.username || url.password) throw new PaperlessError("Leave the user name and password out of the address: the token signs in.", "address");
  if (url.search || url.hash) throw new PaperlessError("Leave anything after ? or # out of the address.", "address");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

const tagList = z.object({ results: z.array(z.object({ id: z.number().int(), name: z.string() })) });
const docList = z.object({
  next: z.string().nullable().optional(),
  results: z.array(
    z.object({
      id: z.number().int(),
      title: z.string().nullable().optional(),
      content: z.string().nullable().optional(),
      created: z.string().nullable().optional(),
      created_date: z.string().nullable().optional(),
      correspondent: z.number().int().nullable().optional(),
    }),
  ),
});
const correspondent = z.object({ name: z.string() });

export interface PaperlessDocument {
  id: number;
  title: string;
  content: string;
  /** The document's date in Paperless (YYYY-MM-DD), when it has one. */
  created: string | null;
  correspondent: string | null;
}

async function getJson(base: string, token: string, path: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      headers: { Authorization: `Token ${token}`, Accept: "application/json" },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new PaperlessError("Couldn't reach Paperless at that address from this server.", "unreachable");
  }
  if (res.status >= 300 && res.status < 400) {
    throw new PaperlessError(`Paperless answered with a redirect (${res.status}): use the address it redirects to, e.g. https:// instead of http://.`, "address");
  }
  if (res.status === 401 || res.status === 403) throw new PaperlessError("Paperless refused the token (check it, and that its user may view the tagged documents).", "auth");
  if (!res.ok) throw new PaperlessError(`Paperless answered ${res.status}.`, "response");
  try {
    return await res.json();
  } catch {
    throw new PaperlessError("Paperless answered with something that isn't its API (is the address right?).", "response");
  }
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new PaperlessError("Paperless answered with something that isn't its API (is the address right?).", "response");
  return r.data;
}

/** The id of the tag named `tagName` (any capitals). */
export async function findTag(base: string, token: string, tagName: string): Promise<number> {
  const data = parse(tagList, await getJson(base, token, `/api/tags/?name__iexact=${encodeURIComponent(tagName)}`));
  const tag = data.results.find((t) => t.name.toLowerCase() === tagName.toLowerCase());
  if (!tag) throw new PaperlessError(`No tag named "${tagName}" in Paperless (or its user can't see it).`, "tag");
  return tag.id;
}

const FIELDS = "fields=id,title,content,created,created_date,correspondent";

/** A listed document with its correspondent's name (looked up once per correspondent). */
async function toDocument(base: string, token: string, d: z.infer<typeof docList>["results"][number], names: Map<number, string | null>): Promise<PaperlessDocument> {
  let who: string | null = null;
  if (d.correspondent) {
    if (!names.has(d.correspondent)) {
      const c = await getJson(base, token, `/api/correspondents/${d.correspondent}/`).catch(() => null);
      const parsed = correspondent.safeParse(c);
      names.set(d.correspondent, parsed.success ? parsed.data.name : null);
    }
    who = names.get(d.correspondent) ?? null;
  }
  const created = (d.created_date ?? d.created ?? "").slice(0, 10);
  return {
    id: d.id,
    title: (d.title ?? "").slice(0, 200),
    content: (d.content ?? "").slice(0, 200_000),
    created: /^\d{4}-\d{2}-\d{2}$/.test(created) ? created : null,
    correspondent: who,
  };
}

/**
 * Documents carrying the tag, newest first, skipping ids in `skip`, at most `limit` that `accept`
 * takes (a copy of a stub already added isn't taken and doesn't count), and at most 250 looked at
 * per check.
 */
export async function listTaggedDocuments(
  base: string,
  token: string,
  tagName: string,
  opts: { skip: ReadonlySet<number>; limit: number; accept?: (doc: PaperlessDocument) => boolean },
): Promise<PaperlessDocument[]> {
  const tagId = await findTag(base, token, tagName);
  const out: PaperlessDocument[] = [];
  const names = new Map<number, string | null>();
  for (let page = 1; page <= MAX_PAGES && out.length < opts.limit; page++) {
    const data = parse(docList, await getJson(base, token, `/api/documents/?tags__id__all=${tagId}&ordering=-created&page_size=${PAGE_SIZE}&page=${page}&${FIELDS}`));
    for (const d of data.results) {
      if (opts.skip.has(d.id) || out.length >= opts.limit) continue;
      const doc = await toDocument(base, token, d, names);
      if (!opts.accept || opts.accept(doc)) out.push(doc);
    }
    if (!data.next) break;
  }
  return out;
}

/** One document carrying the tag, by id (null when it is gone or no longer tagged). */
export async function getTaggedDocument(base: string, token: string, tagName: string, id: number): Promise<PaperlessDocument | null> {
  const tagId = await findTag(base, token, tagName);
  const data = parse(docList, await getJson(base, token, `/api/documents/?tags__id__all=${tagId}&id__in=${id}&page_size=1&${FIELDS}`));
  const d = data.results.find((r) => r.id === id);
  return d ? toDocument(base, token, d, new Map()) : null;
}
