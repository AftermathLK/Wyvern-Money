// Plain: the Model Context Protocol's JSON-RPC side for a stateless, tools-only, read-only server
// (Streamable HTTP, answers as plain JSON, no sessions, no server-to-client requests). No database here:
// the tools come in from the caller.
import { z } from "zod";

/** Newest first; an unknown version asked for gets the newest. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0];
/** What a request without an `MCP-Protocol-Version` header is taken to speak (the spec's rule). */
export const DEFAULT_PROTOCOL = "2025-03-26";
export const SERVER_INFO = { name: "wyvern-money", title: "Wyvern Money", version: "0.1.0" } as const;
/** A batch (older clients) holds at most this many messages. */
export const MAX_BATCH = 20;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

export function isKnownProtocol(v: string): boolean {
  return (PROTOCOL_VERSIONS as readonly string[]).includes(v);
}

/** A failure the person asking should read (bad arguments, nothing in that scope). */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

export interface Tool<C> {
  name: string;
  title: string;
  description: string;
  input: z.ZodType;
  run: (args: never, ctx: C) => Promise<unknown>;
}

/** A tool's arguments are checked by its zod schema before `run` sees them. */
export function defineTool<S extends z.ZodType, C>(t: {
  name: string;
  title: string;
  description: string;
  input: S;
  run: (args: z.output<S>, ctx: C) => Promise<unknown>;
}): Tool<C> {
  return t as unknown as Tool<C>;
}

type Id = string | number;
export interface RpcResponse {
  jsonrpc: "2.0";
  id: Id | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface ServerSpec<C> {
  tools: readonly Tool<C>[];
  instructions: string;
  /** Called when a tool throws something other than a ToolError (logged by the caller, never sent). */
  onError?: (tool: string, err: unknown) => void;
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema, { io: "input", target: "draft-7" }) as Record<string, unknown>;
  delete out.$schema;
  return out;
}

export function toolList<C>(tools: readonly Tool<C>[]) {
  return tools.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: inputSchema(t.input),
    annotations: { title: t.title, ...READ_ONLY },
  }));
}

const fail = (id: Id | null, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id: Id, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const textResult = (text: string, isError = false) => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

function isId(v: unknown): v is Id {
  return (typeof v === "string" && v.length <= 200) || (typeof v === "number" && Number.isSafeInteger(v));
}

function zodProblem(err: z.ZodError): string {
  const parts = err.issues.slice(0, 5).map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message));
  return `Invalid arguments. ${parts.join("; ")}`;
}

/**
 * One JSON-RPC message → its response, or null for a notification (and for a client's response, which
 * this server never asks for).
 */
export async function handleMessage<C>(msg: unknown, spec: ServerSpec<C>, ctx: C): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return fail(null, INVALID_REQUEST, "Invalid request.");
  const m = msg as Record<string, unknown>;
  const hasId = "id" in m && m.id !== undefined;
  if (m.jsonrpc !== "2.0") return fail(hasId && isId(m.id) ? m.id : null, INVALID_REQUEST, "Invalid request.");
  if (typeof m.method !== "string") {
    // A response to a request of ours (we send none), or junk.
    return "result" in m || "error" in m ? null : fail(hasId && isId(m.id) ? m.id : null, INVALID_REQUEST, "Invalid request.");
  }
  if (!hasId) return null; // notifications/initialized, notifications/cancelled, …: nothing to answer
  if (!isId(m.id)) return fail(null, INVALID_REQUEST, "Invalid request id.");
  const id = m.id;
  const params = m.params;

  switch (m.method) {
    case "initialize": {
      const asked = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const version = typeof asked === "string" && isKnownProtocol(asked) ? asked : LATEST_PROTOCOL;
      return ok(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: spec.instructions,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: toolList(spec.tools) });
    case "tools/call": {
      const p = z.object({ name: z.string().max(100), arguments: z.record(z.string(), z.unknown()).optional() }).safeParse(params);
      if (!p.success) return fail(id, INVALID_PARAMS, "tools/call needs a tool name.");
      const tool = spec.tools.find((t) => t.name === p.data.name);
      if (!tool) return fail(id, INVALID_PARAMS, `Unknown tool: ${p.data.name.slice(0, 100)}`);
      const args = tool.input.safeParse(p.data.arguments ?? {});
      if (!args.success) return ok(id, textResult(zodProblem(args.error), true));
      try {
        const data = await tool.run(args.data as never, ctx);
        return ok(id, textResult(JSON.stringify(data)));
      } catch (err) {
        if (err instanceof ToolError) return ok(id, textResult(err.message, true));
        spec.onError?.(tool.name, err);
        return ok(id, textResult("Something went wrong reading that. Try again, or ask for less.", true));
      }
    }
    default:
      return fail(id, METHOD_NOT_FOUND, "Method not found.");
  }
}

/**
 * A POST body (already JSON-parsed) → what to send: `null` = 202 Accepted with no body (only
 * notifications or responses), else the response or, for an older client's batch, the list of them.
 */
export async function handleBody<C>(body: unknown, spec: ServerSpec<C>, ctx: C): Promise<RpcResponse | RpcResponse[] | null> {
  if (Array.isArray(body)) {
    if (!body.length || body.length > MAX_BATCH) return fail(null, INVALID_REQUEST, "Invalid batch.");
    const out: RpcResponse[] = [];
    for (const m of body) {
      const r = await handleMessage(m, spec, ctx);
      if (r) out.push(r);
    }
    return out.length ? out : null;
  }
  return handleMessage(body, spec, ctx);
}

export const parseErrorResponse = (): RpcResponse => fail(null, PARSE_ERROR, "Parse error.");
