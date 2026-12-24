import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  defineTool,
  handleBody,
  handleMessage,
  INVALID_PARAMS,
  INVALID_REQUEST,
  LATEST_PROTOCOL,
  METHOD_NOT_FOUND,
  ToolError,
  type ServerSpec,
} from "./protocol";

interface Ctx {
  who: string;
}

const echo = defineTool({
  name: "echo",
  title: "Echo",
  description: "Says it back.",
  input: z.object({ word: z.string().max(5), times: z.int().min(1).max(3).default(1) }).strict(),
  run: async (a, ctx: Ctx) => ({ said: a.word.repeat(a.times), to: ctx.who }),
});
const refuses = defineTool({
  name: "refuses",
  title: "Refuses",
  description: "Always says no.",
  input: z.object({}).strict(),
  run: async (): Promise<unknown> => {
    throw new ToolError("Not in this scope.");
  },
});
const breaks = defineTool({
  name: "breaks",
  title: "Breaks",
  description: "Throws something unexpected.",
  input: z.object({}).strict(),
  run: async (): Promise<unknown> => {
    throw new Error("connection string postgres://secret@db");
  },
});

const logged: string[] = [];
const spec: ServerSpec<Ctx> = { tools: [echo, refuses, breaks], instructions: "Read only.", onError: (t) => logged.push(t) };
const ctx: Ctx = { who: "alex" };
const call = (body: unknown) => handleBody(body, spec, ctx);

test("initialize answers the version asked for when known, else the newest", async () => {
  const r = (await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } })) as {
    result: { protocolVersion: string; capabilities: unknown; serverInfo: { name: string }; instructions: string };
  };
  assert.equal(r.result.protocolVersion, "2025-06-18");
  assert.deepEqual(r.result.capabilities, { tools: { listChanged: false } });
  assert.equal(r.result.serverInfo.name, "wyvern-money");
  assert.equal(r.result.instructions, "Read only.");
  const newer = (await call({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-01-01" } })) as {
    result: { protocolVersion: string };
  };
  assert.equal(newer.result.protocolVersion, LATEST_PROTOCOL);
});

test("notifications and client responses get no answer", async () => {
  assert.equal(await call({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(await call({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }), null);
  assert.equal(await call({ jsonrpc: "2.0", id: 9, result: {} }), null);
});

test("tools/list describes each tool as read-only with a JSON Schema", async () => {
  const r = (await call({ jsonrpc: "2.0", id: "a", method: "tools/list" })) as {
    id: string;
    result: { tools: { name: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }[] };
  };
  assert.equal(r.id, "a");
  assert.deepEqual(r.result.tools.map((t) => t.name), ["echo", "refuses", "breaks"]);
  const e = r.result.tools[0];
  assert.equal(e.inputSchema.type, "object");
  assert.equal(e.inputSchema.$schema, undefined);
  assert.equal(e.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(e.inputSchema.properties as object), ["word", "times"]);
  assert.equal(e.annotations.readOnlyHint, true);
  assert.equal(e.annotations.destructiveHint, false);
  assert.equal(e.annotations.openWorldHint, false);
});

test("tools/call runs the tool with checked arguments and its context", async () => {
  const r = (await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { word: "hi", times: 2 } } })) as {
    result: { content: { type: string; text: string }[]; isError?: boolean };
  };
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(JSON.parse(r.result.content[0].text), { said: "hihi", to: "alex" });
  const noArgs = (await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "refuses" } })) as {
    result: { content: { text: string }[]; isError: boolean };
  };
  assert.equal(noArgs.result.isError, true);
  assert.equal(noArgs.result.content[0].text, "Not in this scope.");
});

test("bad arguments come back as a tool error the model can read", async () => {
  for (const args of [{ word: "toolong" }, { word: "hi", extra: 1 }, { times: 2 }, { word: "hi", times: 9 }]) {
    const r = (await call({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "echo", arguments: args } })) as {
      result: { content: { text: string }[]; isError: boolean };
    };
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /^Invalid arguments\./);
  }
});

test("an unexpected failure is logged and never sent", async () => {
  logged.length = 0;
  const r = (await call({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "breaks", arguments: {} } })) as {
    result: { content: { text: string }[]; isError: boolean };
  };
  assert.equal(r.result.isError, true);
  assert.doesNotMatch(r.result.content[0].text, /postgres|secret/);
  assert.deepEqual(logged, ["breaks"]);
});

test("unknown tools, methods and malformed messages are JSON-RPC errors", async () => {
  const unknownTool = (await call({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "delete_everything" } })) as {
    error: { code: number };
  };
  assert.equal(unknownTool.error.code, INVALID_PARAMS);
  for (const method of ["resources/list", "prompts/list", "sampling/createMessage", "logging/setLevel"]) {
    const r = (await call({ jsonrpc: "2.0", id: 8, method })) as { error: { code: number } };
    assert.equal(r.error.code, METHOD_NOT_FOUND);
  }
  for (const bad of [null, 3, "x", { id: 1, method: "ping" }, { jsonrpc: "2.0", id: 1 }, { jsonrpc: "2.0", id: null, method: "ping" }, { jsonrpc: "2.0", id: {}, method: "ping" }]) {
    const r = (await handleMessage(bad, spec, ctx)) as { error: { code: number } };
    assert.equal(r.error.code, INVALID_REQUEST);
  }
  const noName = (await call({ jsonrpc: "2.0", id: 10, method: "tools/call", params: {} })) as { error: { code: number } };
  assert.equal(noName.error.code, INVALID_PARAMS);
});

test("an older client's batch gets a list of answers, notifications left out", async () => {
  const r = (await call([
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "nope" },
  ])) as { id: number }[];
  assert.deepEqual(r.map((x) => x.id), [1, 2]);
  assert.equal(await call([{ jsonrpc: "2.0", method: "notifications/initialized" }]), null);
  const empty = (await call([])) as { error: { code: number } };
  assert.equal(empty.error.code, INVALID_REQUEST);
  const big = (await call(Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })))) as { error: { code: number } };
  assert.equal(big.error.code, INVALID_REQUEST);
});
