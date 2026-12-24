import { clientAddress } from "@/lib/http/client-address";
import { peerOf } from "@/lib/http/peer-address";
import { originHeadersOf, originMatches } from "@/lib/http/origin";
import { eq } from "drizzle-orm";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { households } from "@/lib/db/schema";
import { authenticateAiToken } from "@/lib/mcp/auth";
import { DEFAULT_PROTOCOL, handleBody, isKnownProtocol, parseErrorResponse, type ServerSpec } from "@/lib/mcp/protocol";
import { bearerToken, WindowLimiter } from "@/lib/mcp/token";
import { MCP_TOOLS, mcpInstructions, type McpContext } from "@/lib/mcp/tools";
import { loggableError } from "@/lib/log-error";

export const dynamic = "force-dynamic";

/**
 * Read-only AI access (Model Context Protocol, Streamable HTTP, stateless, answers as JSON). Only an
 * `Authorization: Bearer dm_…` token made in Settings works here: cookies are never read, so a browser
 * page can't use someone's session through it. Outside the proxy matcher: the token is checked here.
 */

const MAX_BODY_BYTES = 256 * 1024;
const g = globalThis as unknown as { __dmMcpLimits?: { perToken: WindowLimiter; wrongByIp: WindowLimiter } };
const limits = (g.__dmMcpLimits ??= {
  perToken: new WindowLimiter(120, 60_000),
  wrongByIp: new WindowLimiter(10, 60_000),
});

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;

function plain(status: number, message: string, extra: Record<string, string> = {}) {
  return Response.json({ error: message }, { status, headers: { ...HEADERS, ...extra } });
}

/** The connection's own address, which can't be made up: a proxy's visitors share it, and a right token gets in anyway. */
function wrongTokenKey(req: Request): string {
  const { address, peer } = clientAddress(req.headers.get("x-forwarded-for"), peerOf(req.headers));
  return peer ?? address;
}

/** A browser always sends Origin on a cross-site POST: refuse any that isn't this server (DNS rebinding). */
function originAllowed(req: Request): boolean {
  const origin = req.headers.get("origin");
  // An AI client isn't a browser and sends none; a browser always does.
  if (!origin) return true;
  return originMatches(origin, originHeadersOf(req));
}

export async function POST(req: Request) {
  if (!originAllowed(req)) return plain(403, "Forbidden.");
  const version = req.headers.get("mcp-protocol-version")?.trim() || DEFAULT_PROTOCOL;
  if (!isKnownProtocol(version)) return plain(400, "Unsupported MCP-Protocol-Version.");

  // A right token always gets in: wrong ones from an address are only counted, so nobody sharing that
  // address (everything through one reverse proxy) can lock the others out. A token can't be guessed.
  const token = bearerToken(req.headers.get("authorization"));
  const found = token ? await authenticateAiToken(token) : null;
  if (!found) {
    if (!limits.wrongByIp.hit(wrongTokenKey(req))) return plain(429, "Too many wrong tokens. Wait a minute.", { "Retry-After": "60" });
    return plain(401, "A valid Wyvern Money AI access token is needed (Settings → Data & backup).", {
      "WWW-Authenticate": 'Bearer realm="Wyvern Money", error="invalid_token"',
    });
  }
  if (!limits.perToken.hit(found.tokenId)) return plain(429, "Too many requests. Wait a minute.", { "Retry-After": "60" });

  if (!(req.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) return plain(415, "Send JSON.");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return plain(413, "Too large.");
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return plain(413, "Too large.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json(parseErrorResponse(), { status: 400, headers: HEADERS });
  }
  // An older client's batch counts each message toward the token's limit.
  for (let i = 1; i < (Array.isArray(body) ? body.length : 1); i++) {
    if (!limits.perToken.hit(found.tokenId)) return plain(429, "Too many requests. Wait a minute.", { "Retry-After": "60" });
  }

  const household = await db.query.households.findFirst({
    where: eq(households.id, found.auth.user.householdId),
    columns: { timezone: true, baseCurrency: true },
  });
  if (!household) return plain(401, "A valid Wyvern Money AI access token is needed.");
  const ctx: McpContext = {
    auth: found.auth,
    includePersonal: found.includePersonal,
    today: todayISO(household.timezone),
    currency: household.baseCurrency,
  };
  const spec: ServerSpec<McpContext> = {
    tools: MCP_TOOLS,
    instructions: mcpInstructions(ctx),
    onError: (tool, err) => console.error(`[mcp] ${tool} failed`, loggableError(err)),
  };
  const answer = await handleBody(body, spec, ctx);
  if (!answer) return new Response(null, { status: 202, headers: HEADERS });
  return Response.json(answer, { headers: HEADERS });
}

/** No server-sent event stream and no sessions: GET and DELETE aren't offered (the spec's 405). */
export function GET() {
  return plain(405, "Method not allowed.", { Allow: "POST" });
}

export function DELETE() {
  return plain(405, "Method not allowed.", { Allow: "POST" });
}
