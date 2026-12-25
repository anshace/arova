/**
 * Spec 17c — the MCP client's pure core. Message building, discovery parsing and argument
 * redaction live here; the transport (streamable HTTP first, stdio for local dev) is a thin
 * caller. An MCP server may add tools, but its tools are untrusted: an unannotated tool is a
 * write (approval required) until its annotations say otherwise.
 */

import { createHash } from "node:crypto";
import { readBoundedProviderText } from "./provider-response.ts";

export type McpTool = { name: string; description: string; risk: "READ" | "WRITE" | "EXTERNAL"; source: string };

/** A provider function name is not a transport identity. Keep the exact pair in the
 * request-local binding and never interpret a name that arrived from the model. */
export type McpToolBinding = Readonly<{
  name: string;
  serverName: string;
  toolName: string;
  displayName: string;
  description: string;
}>;

export function bindMcpTools(tools: readonly { serverName: string; toolName: string; description: string }[]): Map<string, McpToolBinding> {
  const bindings = new Map<string, McpToolBinding>();
  const ambiguous = new Set<string>();
  for (const tool of tools) {
    const { serverName, toolName } = tool;
    // JSON tuple boundaries distinguish names which contain punctuation, including colons.
    // 4 + 60 characters fit strict Chat Completions function-name validators.
    const name = "mcp_" + createHash("sha256").update(JSON.stringify([serverName, toolName])).digest("hex").slice(0, 60);
    if (ambiguous.has(name)) continue;
    if (bindings.has(name)) {
      // Refuse duplicate identities and even a theoretical digest collision, not the first one.
      bindings.delete(name);
      ambiguous.add(name);
      continue;
    }
    const labelPart = (value: string) => value.replaceAll("%", "%25").replaceAll(":", "%3A");
    const displayName = "mcp:" + labelPart(serverName) + ":" + labelPart(toolName);
    bindings.set(name, {
      name, serverName, toolName, displayName,
      description: "MCP server " + JSON.stringify(serverName) + ", tool " + JSON.stringify(toolName) + ". " + tool.description,
    });
  }
  return bindings;
}

let nextId = 1;

export function buildToolsListRequest(): { jsonrpc: "2.0"; id: number; method: "tools/list"; params: Record<string, never> } {
  return { jsonrpc: "2.0", id: nextId++, method: "tools/list", params: {} };
}

export function buildToolsCallRequest(name: string, args: Record<string, unknown>): { jsonrpc: "2.0"; id: number; method: "tools/call"; params: { name: string; arguments: Record<string, unknown> } } {
  return { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } };
}

/** An unannotated or malformed tool is never granted READ. These are untrusted wire values,
 * not TypeScript booleans: only a literal true read hint with no destructive/ambiguous hint
 * can qualify. A malformed destructive hint is conservatively treated as external. */
export function classifyMcpTool(tool: { name: string; description?: string; annotations?: unknown }): McpTool {
  const annotations = tool.annotations && typeof tool.annotations === "object" && !Array.isArray(tool.annotations)
    ? tool.annotations as Record<string, unknown> : null;
  const hint = (key: string): unknown => annotations && Object.hasOwn(annotations, key) ? annotations[key] : undefined;
  const destructive = hint("destructiveHint");
  const readOnly = hint("readOnlyHint");
  const risk = destructive !== undefined && destructive !== false ? "EXTERNAL" : readOnly === true ? "READ" : "WRITE";
  return { name: tool.name, description: tool.description ?? "", risk, source: "mcp-default" };
}

export function parseToolList(response: unknown): McpTool[] {
  const tools = (response as { result?: { tools?: unknown } } | null)?.result?.tools;
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((t) => {
    const tool = t as { name?: unknown; description?: unknown; annotations?: unknown };
    if (typeof tool?.name !== "string") return [];
    return [classifyMcpTool({ name: tool.name, description: typeof tool.description === "string" ? tool.description : undefined, annotations: tool.annotations })];
  });
}

/** Text content joined; protocol and application errors must not become successful output. */
export function parseToolResult(response: unknown): string | null {
  const reply = response as { error?: unknown; result?: { isError?: unknown; content?: unknown } } | null;
  if (reply?.error || (reply?.result?.isError !== undefined && reply.result.isError !== false)) return null;
  const content = reply?.result?.content;
  if (!Array.isArray(content)) return null;
  return content
    .filter((c): c is { type: "text"; text: string } => (c as { type?: string })?.type === "text" && typeof (c as { text?: string })?.text === "string")
    .map((c) => c.text)
    .join("\n");
}

const SECRET_KEY = /pass(word)?|secret|token|api[-_]?key|credential|bearer|auth/i;

/** Audit rows quote arguments, but a quoted argument must never be a credential. */
export function redactArguments(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, SECRET_KEY.test(k) ? "[redacted]" : v]));
}

/** A transport endpoint resolved from a seat's server config. The credential LABEL rides; the
 * secret itself is resolved from the vault at call time and never stored here. */
export type McpEndpoint = { url: string; authorization?: string; credentialLabel?: string };

/** Streamable HTTP first (spec 17c); stdio has no URL in this process and is refused. */
export function mcpEndpointFromConfig(server: { name: string; transport: string; url?: string }, credentialsByServer: Record<string, string>): McpEndpoint | null {
  if (server.transport !== "http" || !server.url) return null;
  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const credentialLabel = credentialsByServer[server.name];
  return { url: server.url, ...(credentialLabel ? { credentialLabel } : {}) };
}

type McpResponse = { jsonrpc: "2.0"; id: number; result?: Record<string, unknown>; error?: { code: number; message: string } };
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** A response must answer this request, not a notification, server request or another ID. */
function isMcpResponse(value: unknown, expectedId: number): value is McpResponse {
  if (!isRecord(value) || value.jsonrpc !== "2.0" || value.id !== expectedId || Object.hasOwn(value, "method")) return false;
  const hasResult = Object.hasOwn(value, "result");
  const hasError = Object.hasOwn(value, "error");
  if (hasResult === hasError) return false;
  if (hasResult) return isRecord(value.result);
  return isRecord(value.error) && Number.isInteger(value.error.code) && typeof value.error.message === "string";
}

/** Streamable HTTP can carry notifications or unrelated frames before the actual response.
 * SSE data fields belong to one event, including line breaks inside a JSON object. */
export function parseMcpSseResponse(text: string, expectedId: number): McpResponse | null {
  let data: string[] = [];
  const frame = (): McpResponse | null => {
    const raw = data.join("\n");
    data = [];
    if (!raw.trim()) return null;
    try {
      const value: unknown = JSON.parse(raw);
      return isMcpResponse(value, expectedId) ? value : null;
    } catch {
      return null;
    }
  };
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (line === "") {
      const response = frame();
      if (response) return response;
    } else if (line.startsWith("data:")) {
      data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  return frame();
}

/**
 * Streamable-HTTP transport, stateless v1: every call is a self-contained POST and no session id
 * is persisted — a server that requires sessions fails honestly at discovery, which the UI shows
 * as dormant rather than pretending the server contributes tools.
 */
async function mcpRequest(endpoint: McpEndpoint, payload: { jsonrpc: "2.0"; id: number; method: string; params: unknown }, authorization: string | undefined, timeoutMs: number): Promise<McpResponse> {
  const res = await fetch(endpoint.url, {
    method: "POST",
    // A configured endpoint is the destination for credentials and tool arguments. Do not
    // let its response choose a second destination, including a method-preserving redirect.
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    if ([301, 302, 303, 307, 308].includes(res.status)) throw new Error("MCP endpoint redirected; configure its final URL");
    throw new Error(`MCP server answered HTTP ${res.status}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  const text = await readBoundedProviderText(res);
  if (contentType.includes("text/event-stream")) {
    const frame = parseMcpSseResponse(text, payload.id);
    if (frame === null) throw new Error("MCP stream carried no matching JSON-RPC response");
    return frame;
  }
  let response: unknown;
  try { response = JSON.parse(text); } catch { throw new Error("MCP server returned invalid JSON"); }
  if (!isMcpResponse(response, payload.id)) throw new Error("MCP server returned no matching JSON-RPC response");
  return response;
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

/** Discovery = initialize + tools/list. Bounded by the caller's timeout; failures are honest. */
export async function mcpDiscoverTools(endpoint: McpEndpoint, authorization: string | undefined, timeoutMs = 10_000): Promise<McpTool[]> {
  const init = await mcpRequest(endpoint, { jsonrpc: "2.0", id: nextId++, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "arova", version: "1.0" } } }, authorization, timeoutMs);
  if (init.error) throw new Error(`MCP initialize refused: ${init.error.message}`);
  const list = await mcpRequest(endpoint, buildToolsListRequest(), authorization, timeoutMs);
  if (list.error) throw new Error(`MCP tools/list refused: ${list.error.message}`);
  if (!Array.isArray(list.result?.tools)) throw new Error("MCP tools/list carried no tool list");
  return parseToolList(list);
}

/** One tool call. Protocol and application errors surface as failures, not fabricated results. */
export async function mcpCallTool(endpoint: McpEndpoint, name: string, args: Record<string, unknown>, authorization: string | undefined, timeoutMs = 20_000): Promise<string> {
  const response = await mcpRequest(endpoint, buildToolsCallRequest(name, args), authorization, timeoutMs);
  const text = parseToolResult(response);
  if (text === null) {
    if (response.error) throw new Error(response.error.message);
    if (response.result?.isError === true) throw new Error("MCP tool reported an application error");
    throw new Error("MCP tool returned a malformed result");
  }
  return text;
}
