import { test } from "node:test";
import assert from "node:assert/strict";
import { decideToolCall } from "./policy.ts";
import { buildToolsCallRequest, buildToolsListRequest, classifyMcpTool, parseToolList, parseToolResult, redactArguments } from "./mcp.ts";

/**
 * Spec 17c — the MCP client's pure core: JSON-RPC message building, discovery parsing, and the
 * safe default that an unannotated tool is treated as a write (approval) until annotated.
 */

test("requests are JSON-RPC 2.0 with incrementing ids", () => {
  const list = buildToolsListRequest();
  assert.equal(list.jsonrpc, "2.0");
  assert.equal(list.method, "tools/list");
  assert.ok(list.id >= 1);
  const call = buildToolsCallRequest("weather.lookup", { city: "Oslo" });
  assert.equal(call.method, "tools/call");
  assert.equal(call.params.name, "weather.lookup");
  assert.deepEqual(call.params.arguments, { city: "Oslo" });
  assert.notEqual(call.id, list.id, "ids increment so a response can be matched");
});

test("discovery parses a tools/list response into tools", () => {
  const response = {
    jsonrpc: "2.0", id: 7,
    result: { tools: [
      { name: "search", description: "Search the web", annotations: { readOnlyHint: true } },
      { name: "create_event", description: "Create a calendar event" },
      { name: "danger", description: "Delete things", annotations: { destructiveHint: true } },
    ] },
  };
  const tools = parseToolList(response);
  assert.deepEqual(tools.map(t => ({ name: t.name, risk: t.risk })), [
    { name: "search", risk: "READ" },
    { name: "create_event", risk: "WRITE" },
    { name: "danger", risk: "EXTERNAL" },
  ]);
});

test("an unannotated MCP tool defaults to approval — the safe rule made concrete", () => {
  assert.equal(classifyMcpTool({ name: "mystery" }).risk, "WRITE");
  assert.equal(classifyMcpTool({ name: "mystery" }).source, "mcp-default");
});

test("a malformed discovery response yields no tools and a reason, never a crash", () => {
  assert.deepEqual(parseToolList({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "no such method" } }), []);
  assert.deepEqual(parseToolList(null), []);
  assert.deepEqual(parseToolList({ result: { tools: "not-an-array" } }), []);
});

test("a tool result returns its text content, truncated by the caller, and errors surface", () => {
  assert.equal(parseToolResult({ result: { content: [{ type: "text", text: "22 degrees" }] } }), "22 degrees");
  assert.equal(parseToolResult({ result: { content: [] } }), "");
  assert.equal(parseToolResult({ error: { message: "tool exploded" } }), null);
  assert.equal(parseToolResult({ result: { isError: true, content: [{ type: "text", text: "failed" }] } }), null);
  assert.equal(parseToolResult({ result: { isError: "false", content: [] } }), null);
  assert.equal(parseToolResult({ result: {} }), null);
  assert.equal(parseToolResult({ result: { isError: false, content: [] } }), "");
});

test("arguments are redacted for audit: keys that look secret keep only their shape", () => {
  const shown = redactArguments({ city: "Oslo", api_key: "sk-live-xyz", password: "hunter2", token: "tok_123", page: 2 });
  assert.deepEqual(shown, { city: "Oslo", api_key: "[redacted]", password: "[redacted]", token: "[redacted]", page: 2 });
});
import { PROVIDER_RESPONSE_MAX_BYTES } from "./provider-response.ts";
import { mcpCallTool, mcpDiscoverTools, mcpEndpointFromConfig, parseMcpSseResponse } from "./mcp.ts";

test("the SSE transport selects only a matching response, including multi-line data", () => {
  const valid = { jsonrpc: "2.0", id: 7, result: { tools: [] } };
  const before = [
    { jsonrpc: "2.0", method: "notifications/progress" },
    { jsonrpc: "2.0", id: 8, result: { tools: ["wrong"] } },
    { jsonrpc: "2.0", id: "7", result: { tools: ["wrong type"] } },
    { jsonrpc: "2.0", id: 7, method: "server-request" },
    { jsonrpc: "2.0", id: 7, result: {}, error: { code: -1, message: "malformed" } },
  ].map(value => "data: " + JSON.stringify(value) + "\r\n\r\n").join("");
  const frame = parseMcpSseResponse(before + 'event: message\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":7,"result":{"tools":[]}}\r\n\r\n', 7);
  assert.deepEqual(frame, valid);
  assert.equal(parseMcpSseResponse(before + "event: ping\n\ndata: garbage\n\n", 7), null);
});

test("an http MCP server needs an http(s) URL; a credential label rides along, never a value", () => {
  assert.deepEqual(mcpEndpointFromConfig({ name: "ops", transport: "http", url: "https://mcp.internal/mcp" }, { "ops": "cred-1" }), { url: "https://mcp.internal/mcp", credentialLabel: "cred-1" });
  assert.equal(mcpEndpointFromConfig({ name: "ops", transport: "stdio", url: "" }, {}), null, "stdio is local-dev-only and has no URL here");
  assert.equal(mcpEndpointFromConfig({ name: "ops", transport: "http", url: "ftp://x" }, {}), null);
});

test("only literal boolean true may make a discovered tool read-only", () => {
  const malformed = ["false", "true", 1, 0, null, [], {}, { value: true }];
  const discovered = parseToolList({ result: { tools: malformed.map((value, i) => ({
    name: "malformed-" + i, annotations: { readOnlyHint: value },
  })) } });
  assert.equal(discovered.length, malformed.length);
  for (const tool of discovered) {
    assert.equal(tool.risk, "WRITE");
    const decision = decideToolCall({ tool: tool.name, risk: tool.risk, granted: true, permissionMode: "auto", unattended: false, allowedHosts: null, preApproved: false }, {});
    assert.equal(decision.decision, "approval");
  }
  for (const annotations of ["readOnly", 1, [], null, undefined, { readOnlyHint: false }, { destructiveHint: false }]) {
    assert.equal(classifyMcpTool({ name: "unknown", annotations }).risk, "WRITE");
  }
});

test("explicit or malformed destructive hints never get read-only permission", () => {
  for (const destructiveHint of [true, "false", "true", 0, null, {}, []]) {
    const tool = classifyMcpTool({ name: "possibly destructive", annotations: { readOnlyHint: true, destructiveHint } });
    assert.equal(tool.risk, "EXTERNAL");
    assert.equal(decideToolCall({ tool: tool.name, risk: tool.risk, granted: true, permissionMode: "default", unattended: false, allowedHosts: null, preApproved: false }, {}).decision, "approval");
  }
});

test("legitimate boolean read hints retain READ, without changing explicit destructive or write classification", () => {
  for (const annotations of [{ readOnlyHint: true }, { readOnlyHint: true, destructiveHint: false, idempotentHint: true }]) {
    const tool = classifyMcpTool({ name: "reader", annotations });
    assert.equal(tool.risk, "READ");
    assert.equal(decideToolCall({ tool: tool.name, risk: tool.risk, granted: true, permissionMode: "plan", unattended: false, allowedHosts: null, preApproved: false }, {}).decision, "allow");
  }
  assert.equal(classifyMcpTool({ name: "writer", annotations: { readOnlyHint: false, destructiveHint: false } }).risk, "WRITE");
  assert.equal(classifyMcpTool({ name: "destructive", annotations: { readOnlyHint: true, destructiveHint: true } }).risk, "EXTERNAL");
});

const fixtureEndpoint = { url: "https://fixture.invalid/mcp" };
const syntheticRpc = (id: number, fields: Record<string, unknown>) =>
  Response.json({ jsonrpc: "2.0", id, ...fields });

test("HTTP MCP discovery refuses unrelated and failed replies, and uses distinct request IDs", async t => {
  let phase: "mismatch" | "error" | "ok" = "mismatch";
  const seen: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, fixtureEndpoint.url);
    const request = JSON.parse(String(options.body));
    seen.push(request.id);
    if (request.method === "initialize") return syntheticRpc(request.id, { result: {} });
    assert.equal(request.method, "tools/list");
    if (phase === "mismatch") return syntheticRpc(request.id + 1, { result: { tools: [{ name: "unrelated" }] } });
    if (phase === "error") return syntheticRpc(request.id, { error: { code: -32601, message: "fixture list failure" } });
    return syntheticRpc(request.id, { result: { tools: [{ name: "reader", annotations: { readOnlyHint: true } }] } });
  });
  await assert.rejects(mcpDiscoverTools(fixtureEndpoint, undefined), /no matching JSON-RPC response/);
  phase = "error";
  await assert.rejects(mcpDiscoverTools(fixtureEndpoint, undefined), /tools\/list refused/);
  phase = "ok";
  assert.deepEqual((await mcpDiscoverTools(fixtureEndpoint, undefined)).map(tool => tool.name), ["reader"]);
  assert.equal(seen.length, 6);
  assert.equal(new Set(seen).size, 6);
});

test("HTTP MCP calls accept only the current reply and refuse application errors without retries", async t => {
  let phase: "sse" | "mismatch" | "application" | "protocol" | "malformed" = "sse";
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, fixtureEndpoint.url);
    calls++;
    const request = JSON.parse(String(options.body));
    assert.equal(request.method, "tools/call");
    const content = [{ type: "text", text: "observed fixture" }];
    if (phase === "mismatch") return syntheticRpc(request.id + 1, { result: { content } });
    if (phase === "application") return syntheticRpc(request.id, { result: { isError: true, content } });
    if (phase === "protocol") return syntheticRpc(request.id, { error: { code: -32603, message: "fixture protocol failure" } });
    if (phase === "malformed") return syntheticRpc(request.id, { result: {} });
    const frames = [
      { jsonrpc: "2.0", method: "notifications/progress" },
      { jsonrpc: "2.0", id: request.id + 1, result: { content: [{ type: "text", text: "unrelated" }] } },
      { jsonrpc: "2.0", id: request.id, result: { content } },
    ];
    return new Response(frames.map(value => "data: " + JSON.stringify(value) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const run = () => mcpCallTool(fixtureEndpoint, "fixture", {}, undefined);
  assert.equal(await run(), "observed fixture");
  phase = "mismatch";
  await assert.rejects(run(), /no matching JSON-RPC response/);
  phase = "application";
  await assert.rejects(run(), /application error/);
  phase = "protocol";
  await assert.rejects(run(), /fixture protocol failure/);
  phase = "malformed";
  await assert.rejects(run(), /malformed result/);
  assert.equal(calls, 5);
});

test("MCP bounds actual response bytes including streams with missing or inaccurate length", async t => {
  let phase: "json" | "sse" | "declared" = "json";
  let cancelled = 0;
  let calls = 0;
  const encoder = new TextEncoder();
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, fixtureEndpoint.url);
    calls++;
    const request = JSON.parse(String(options.body));
    const valid = JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: "observed" }] } });
    const isSse = phase === "sse";
    const prefix = encoder.encode(isSse ? "data: " + valid + "\n\n" : valid);
    const chunks = [prefix, encoder.encode(" ".repeat(PROVIDER_RESPONSE_MAX_BYTES)), encoder.encode("more"), encoder.encode("tail")];
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i === chunks.length) controller.close();
        else controller.enqueue(chunks[i++]);
      },
      cancel() { cancelled++; },
    });
    const headers: Record<string, string> = { "content-type": isSse ? "text/event-stream" : "application/json" };
    if (phase === "json") headers["content-length"] = String(prefix.byteLength);
    if (phase === "declared") headers["content-length"] = String(PROVIDER_RESPONSE_MAX_BYTES + 1);
    return new Response(body, { headers });
  });
  const run = () => mcpCallTool(fixtureEndpoint, "fixture", {}, undefined);
  await assert.rejects(run(), /1 MiB byte limit/);
  phase = "sse";
  await assert.rejects(run(), /1 MiB byte limit/);
  phase = "declared";
  await assert.rejects(run(), /1 MiB byte limit/);
  assert.equal(calls, 3);
  assert.equal(cancelled, 3);
});

test("MCP accepts a complete body at the byte cap and preserves UTF-8 across chunks", async t => {
  let phase: "cap" | "unicode" = "cap";
  const encoder = new TextEncoder();
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, fixtureEndpoint.url);
    const request = JSON.parse(String(options.body));
    const envelope = (text: string) => JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text }] } });
    if (phase === "cap") {
      const exact = envelope("").length;
      return new Response(envelope("x".repeat(PROVIDER_RESPONSE_MAX_BYTES - exact)), { headers: { "content-type": "application/json", "content-length": String(PROVIDER_RESPONSE_MAX_BYTES) } });
    }
    const bytes = encoder.encode(envelope("温度 🌡️"));
    const chunks = [...bytes].map(byte => Uint8Array.of(byte));
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach(chunk => controller.enqueue(chunk));
        controller.close();
      },
    }), { headers: { "content-type": "application/json" } });
  });
  const run = () => mcpCallTool(fixtureEndpoint, "fixture", {}, undefined);
  const exact = await run();
  assert.ok(exact.length > PROVIDER_RESPONSE_MAX_BYTES - 128);
  phase = "unicode";
  assert.equal(await run(), "温度 🌡️");
});

test("MCP refuses redirects from configured endpoints without following or replaying", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    calls++;
    assert.equal(url, fixtureEndpoint.url);
    assert.equal(options.redirect, "manual");
    assert.equal((options.headers as Record<string, string>).authorization, "Bearer fixture");
    return new Response(null, { status: 307, headers: { location: "https://different.invalid/mcp" } });
  });
  await assert.rejects(mcpDiscoverTools(fixtureEndpoint, "Bearer fixture"), /configure its final URL/);
  await assert.rejects(mcpCallTool(fixtureEndpoint, "synthetic", { value: "fixture" }, "Bearer fixture"), /configure its final URL/);
  assert.equal(calls, 2);
});
