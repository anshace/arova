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
export type McpEndpoint = { url: string; ephemeralSession?: true; authorization?: string; credentialLabel?: string };

/** Streamable HTTP first (spec 17c); stdio has no URL in this process and is refused. */
export function mcpEndpointFromConfig(server: { name: string; transport: string; url?: string; ephemeralSession?: boolean }, credentialsByServer: Record<string, string>): McpEndpoint | null {
  if (server.transport !== "http" || !server.url) return null;
  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (server.ephemeralSession === true && (url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !["127.0.0.1","[::1]","localhost"].includes(url.hostname)))) return null;
  const credentialLabel = credentialsByServer[server.name];
  return { url: server.url, ...(server.ephemeralSession === true ? { ephemeralSession: true } : {}), ...(credentialLabel ? { credentialLabel } : {}) };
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

class McpSessionEndedError extends Error {}
// Board actions display or store the message. Never pass through an arbitrary exception from a
// fetch implementation, stream, parser or remote server in session mode (including Error.cause).
const SAFE_SESSION_MESSAGES = new Set([
  "MCP endpoint redirected; configure its final URL", "MCP session returned an unsupported content type",
  "MCP stream carried no matching JSON-RPC response", "MCP server returned invalid JSON",
  "MCP server returned no matching JSON-RPC response", "MCP session changed unexpectedly",
  "MCP session header was invalid", "MCP server did not negotiate the supported tools protocol",
  "MCP initialization notification was not accepted", "MCP session returned an unsupported tool list",
  "MCP configuration or authorization changed", "MCP operation expired", "Provider response exceeded the 1 MiB byte limit",
]);
function safeSessionError(error: unknown): Error {
  const message = error instanceof Error ? error.message : "";
  if (SAFE_SESSION_MESSAGES.has(message) || /^MCP server answered HTTP [1-5]\d\d(?:; the session ended)?$/.test(message))
    return new Error(message);
  return new Error("MCP session transport did not complete");
}


/** Shared bounded JSON/SSE request transport. Redirects are never followed. */
async function mcpRequest(endpoint: McpEndpoint, payload: { jsonrpc: "2.0"; id: number; method: string; params: unknown }, authorization: string | undefined, timeoutMs: number, sessionOptions?: { headers?: Record<string,string>; onHeaders?: (headers:Headers) => void }): Promise<McpResponse> {
  const res = await fetch(endpoint.url, {
    method: "POST",
    // A configured endpoint is the destination for credentials and tool arguments. Do not
    // let its response choose a second destination, including a method-preserving redirect.
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authorization ? { authorization } : {}),
      ...sessionOptions?.headers,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    if (sessionOptions?.headers && [404,410].includes(res.status)) throw new McpSessionEndedError(`MCP server answered HTTP ${res.status}; the session ended`);
    if ([301, 302, 303, 307, 308].includes(res.status)) throw new Error("MCP endpoint redirected; configure its final URL");
    throw new Error(`MCP server answered HTTP ${res.status}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  try {
    sessionOptions?.onHeaders?.(res.headers);
    const returnedSession = res.headers.get("Mcp-Session-Id");
    if (sessionOptions?.headers && returnedSession !== null && returnedSession !== sessionOptions.headers["Mcp-Session-Id"])
      throw new Error("MCP session changed unexpectedly");
    if (sessionOptions && !["application/json", "text/event-stream"].includes(contentType.split(";")[0].trim().toLowerCase())) throw new Error("MCP session returned an unsupported content type");
  } catch (error) { void res.body?.cancel().catch(() => {}); throw error; }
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
export async function mcpDiscoverTools(endpoint: McpEndpoint, authorization: string | undefined, timeoutMs = 10_000, scope?: McpOperationScope): Promise<McpTool[]> {
  if (endpoint.ephemeralSession) {
    if (!scope) throw new Error("MCP discovery requires a current seat scope");
    const invocation = await openMcpInvocation(endpoint, authorization, scope, timeoutMs);
    try { return invocation.tools; } finally { await invocation.close(); }
  }
  const init = await mcpRequest(endpoint, { jsonrpc: "2.0", id: nextId++, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "arova", version: "1.0" } } }, authorization, timeoutMs);
  if (init.error) throw new Error(`MCP initialize refused: ${init.error.message}`);
  const list = await mcpRequest(endpoint, buildToolsListRequest(), authorization, timeoutMs);
  if (list.error) throw new Error(`MCP tools/list refused: ${list.error.message}`);
  if (!Array.isArray(list.result?.tools)) throw new Error("MCP tools/list carried no tool list");
  return parseToolList(list);
}

/** One tool call. Protocol and application errors surface as failures, not fabricated results. */
export async function mcpCallTool(endpoint: McpEndpoint, name: string, args: Record<string, unknown>, authorization: string | undefined, timeoutMs = 20_000): Promise<string> {
  if (endpoint.ephemeralSession) throw new Error("MCP session invocation requires current discovery and authorization");
  const response = await mcpRequest(endpoint, buildToolsCallRequest(name, args), authorization, timeoutMs);
  const text = parseToolResult(response);
  if (text === null) {
    if (response.error) throw new Error(response.error.message);
    if (response.result?.isError === true) throw new Error("MCP tool reported an application error");
    throw new Error("MCP tool returned a malformed result");
  }
  return text;
}

export type McpOperationScope = { workspaceId: string; seatId: string; grantIsCurrent?: () => Promise<boolean> };
export type McpInvocation = {
  tools: McpTool[];
  call(name: string, args: Record<string, unknown>, currentScope: McpOperationScope): Promise<string>;
  close(): Promise<void>;
};

/** No process/session cache. The header exists only inside a single operation and is never serialised.
 * A fresh operation must rediscover its exact roster; a failed or terminated call is never replayed. */
export async function openMcpInvocation(endpoint: McpEndpoint, authorization: string | undefined,
  scope: McpOperationScope, timeoutMs = 10_000): Promise<McpInvocation> {
  const workspaceId = scope.workspaceId, seatId = scope.seatId;
  if (!workspaceId || !seatId) throw new Error("MCP operation scope is unavailable");
  const local = { ...endpoint };
  if (local.ephemeralSession && !mcpEndpointFromConfig({name:"bound",transport:"http",url:local.url,ephemeralSession:true},{}))
    throw new Error("MCP session requires a supported endpoint");
  const grantIsCurrent = scope.grantIsCurrent;
  const checkedGrant = async () => { try { return !!grantIsCurrent && await grantIsCurrent() === true; } catch { return false; } };
  if (local.ephemeralSession && !await checkedGrant()) throw new Error("MCP configuration or authorization changed");
  let closed = false, dispatched = false;
  const deadline = Date.now() + 30_000;
  let session: string | undefined;
  const privateValues = () => [...new Set([session,authorization,authorization?.replace(/^Bearer\s+/i,"")].filter((v):v is string => !!v))].sort((a,b)=>b.length-a.length);
  const scrub = (value:string) => privateValues().reduce((safe,privateValue)=>safe.replaceAll(privateValue,"[redacted]"),value);
  const headers = () => ({
    ...(authorization ? { authorization } : {}), accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION, ...(session ? { "Mcp-Session-Id": session } : {}),
  });
  const close = async () => {
    if (closed) return;
    closed = true;
    if (!session) return;
    const cleanup = headers(); session = undefined;
    if (!await checkedGrant()) return;
    // A server may refuse session deletion. The local caller cannot reuse the session regardless.
    try { const r = await fetch(local.url,{method:"DELETE",headers:cleanup,redirect:"manual",signal:AbortSignal.timeout(1500)});
      void r.body?.cancel().catch(() => {}); } catch { /* no cleanup replay */ }
  };
  const dropEnded = (error:unknown) => { if (error instanceof McpSessionEndedError) { session=undefined; closed=true; } };
  const assertLive = () => { if (closed || (local.ephemeralSession && Date.now() >= deadline)) throw new Error("MCP operation expired"); };
  const revalidate = async () => {
    assertLive();
    if (!await checkedGrant()) {
      session = undefined; closed = true;
      throw new Error("MCP configuration or authorization changed");
    }
    assertLive();
  };
  try {
    let tools: McpTool[];
    if (!local.ephemeralSession) {
      tools = await mcpDiscoverTools(local,authorization,timeoutMs);
    } else {
      // Only accept this explicitly supported protocol revision and a bounded visible session handle.
      const initialized = await mcpRequest(local, { jsonrpc:"2.0",id:nextId++,method:"initialize",
        params:{protocolVersion:MCP_PROTOCOL_VERSION, capabilities:{}, clientInfo:{name:"arova",version:"1.0"}} },
        authorization,timeoutMs,{ onHeaders: h => {
          const value = h.get("Mcp-Session-Id");
          if (value !== null && !/^[\x21-\x7e]{16,256}$/.test(value)) throw new Error("MCP session header was invalid");
          session = value ?? undefined;
        } });
      if (initialized.error || initialized.result?.protocolVersion !== MCP_PROTOCOL_VERSION ||
          !isRecord(initialized.result?.capabilities) || !isRecord(initialized.result.capabilities.tools)) {
        throw new Error("MCP server did not negotiate the supported tools protocol");
      }
      await revalidate();
      const notification = await fetch(local.url, {method:"POST",redirect:"manual",headers:{...headers(),"content-type":"application/json"},
        body:JSON.stringify({jsonrpc:"2.0",method:"notifications/initialized"}),signal:AbortSignal.timeout(timeoutMs)});
      void notification.body?.cancel().catch(()=>{});
      if (notification.status !== 202) throw new Error("MCP initialization notification was not accepted");
      await revalidate();
      const list = await mcpRequest(local,buildToolsListRequest(),authorization,timeoutMs,{ headers:headers() });
      if (list.error || !Array.isArray(list.result?.tools) || list.result.nextCursor) throw new Error("MCP session returned an unsupported tool list");
      await revalidate();
      tools=parseToolList(list).filter(tool=>!privateValues().some(secret=>tool.name.includes(secret)))
        .map(tool=>({...tool,description:scrub(tool.description)}));
    }
    assertLive();
    const allowed = new Set<string>(), duplicates = new Set<string>();
    for (const tool of tools) { if (allowed.has(tool.name)) duplicates.add(tool.name); else allowed.add(tool.name); }
    for (const name of duplicates) allowed.delete(name);
    return {tools,close,async call(name,args,currentScope) {
      if(dispatched || !allowed.has(name) || currentScope.workspaceId!==workspaceId || currentScope.seatId!==seatId)
        throw new Error("MCP invocation does not match the current scope and discovered tool");
      dispatched = true;
      assertLive();
      if (!local.ephemeralSession) return mcpCallTool(local,name,args,authorization);
      if (!await checkedGrant()) {
        // Drop the old grant without contacting a revoked endpoint again.
        session=undefined; closed=true; throw new Error("MCP configuration or authorization changed");
      }
      assertLive();
      let result: McpResponse;
      try { result = await mcpRequest(local,buildToolsCallRequest(name,args),authorization,20_000,{headers:headers()}); }
      catch (error) { dropEnded(error); throw safeSessionError(error); }
      const text=parseToolResult(result);
      if (text===null) throw new Error("MCP session tool failed or returned an invalid result");
      return scrub(text);
    }};
  } catch (error) { dropEnded(error); await close(); throw local.ephemeralSession ? safeSessionError(error) : error; }
}
