/**
 * The read-only tool loop: the model may call local tools and the policy-guarded fetch/search,
 * never a shell. The loop is bounded, audited, and returns the sources it actually used.
 *
 * Kept dependency-free of Next and the database so it can be tested with a fake completion.
 */

import { createHash } from "node:crypto";
import type { ModelMessage, ToolCall, ToolDefinition } from "./model-gateway.ts";
import type { McpToolBinding } from "./mcp.ts";
import type { memoryProvenance } from "./memory.ts";
import { runLocalTool } from "./local-tools.ts";
import { webFetch, type FetchPolicy } from "./web-fetch.ts";
import { addSource, citationReport, createLedger, type CitationLedger, type CitationReport, type CitationSource } from "./citations.ts";
import { splitReasoning } from "./markdown.ts";
import { formatSearchResults, searchWeb, type SearchProfile } from "./web-search.ts";

export const READONLY_TOOL_IDS = ["calc", "now_in_timezone", "json_transform", "checksum", "web_fetch"] as const;
export type ToolLoopEvent = { type: "tool"; name: string; status: "running" | "completed" | "failed"; detail?: string };
export type ToolExecution = { ok: boolean; output: string; sources?: CitationSource[] };
export type ToolLoopCompletionFailure = "budget" | "completion";
export type ToolLoopResult = { content: string; used: string[]; sources: CitationSource[]; citations: CitationReport; partial: boolean; stopped: boolean; /** The model-turn or tool-request ceiling was reached, not the output-token cap. */ stepLimit: boolean; /** The run-wide tool-request dispatch ceiling was reached. */ toolRequestLimit?: boolean; /** Identical tool requests reached the retry guard before another execution. */ repetitionLimit: boolean; completionFailure?: ToolLoopCompletionFailure };
export type ToolLoopDeps = { searchProfile?: SearchProfile; fetchImpl?: typeof fetch; lookup?: FetchPolicy["lookup"]; /** Exact per-reply MCP roster, separate from static grants and the model-supplied name. */ mcpBindings?: ReadonlyMap<string, McpToolBinding>; /** The caller owns the vault, policy and audit. */ mcpExecutor?: (binding: McpToolBinding, args: Record<string, unknown>) => Promise<ToolExecution> };
export type CompleteTurn = (messages: ModelMessage[], tools: ToolDefinition[]) => Promise<{ content: string; toolCalls: ToolCall[] }>;

/**
 * Shared metadata for unary and streaming tool-loop replies. Memory here means
 * the selected context supplied to the model, not proof that it used every
 * note. Project only IDs and counts, never memory text.
 */
export function toolLoopMetadata(result: ToolLoopResult, profile: { name: string; model: string }, hop: { peer: { name: string }; question: string } | null, memory: ReturnType<typeof memoryProvenance>): {
  provider: string;
  model: string;
  toolsUsed?: string[];
  sources?: CitationSource[];
  citations: CitationReport;
  incomplete?: boolean;
  stopped?: boolean;
  stepLimit?: boolean;
  toolRequestLimit?: boolean;
  repetitionLimit?: boolean;
  completionFailure?: ToolLoopCompletionFailure;
  truncated?: boolean;
  consulted?: { name: string; question: string }[];
  memory?: ReturnType<typeof memoryProvenance>;
} {
  return {
    provider: profile.name,
    model: profile.model,
    ...(result.used.length ? { toolsUsed: result.used } : {}),
    ...(result.sources.length ? { sources: result.sources } : {}),
    citations: result.citations,
    ...(result.stopped ? { incomplete: true, stopped: true } : result.partial ? { incomplete: true, ...(result.stepLimit ? { stepLimit: true, ...(result.toolRequestLimit ? { toolRequestLimit: true } : {}) } : result.repetitionLimit ? { repetitionLimit: true } : result.completionFailure ? { completionFailure: result.completionFailure } : { truncated: true }) } : {}),
    ...(hop ? { consulted: [{ name: hop.peer.name, question: hop.question }] } : {}),
    ...(memory.count > 0 ? { memory: { count: memory.count, ids: memory.ids, chars: memory.chars, line: memory.line } } : {}),
  };
}

const schema = (description: string, properties: Record<string, unknown>, required: string[]): ToolDefinition["function"]["parameters"] => ({
  type: "object", properties, required, additionalProperties: false,
});
const stringProp = (description: string) => ({ type: "string", description });

const SCHEMAS: Record<string, { description: string; parameters: Record<string, unknown> }> = {
  calc: { description: "Evaluate an arithmetic expression exactly as written (numbers, + - * / % ^, parentheses).", parameters: schema("Arithmetic expression.", { expression: stringProp("The expression, e.g. 2 * (3 + 4).") }, ["expression"]) },
  now_in_timezone: { description: "Read the current time (or a given instant) in a named IANA time zone.", parameters: schema("Time-zone lookup.", { zone: stringProp("IANA zone, e.g. Europe/Berlin."), instant: stringProp("Optional ISO instant; omit for now.") }, ["zone"]) },
  json_transform: { description: "Pretty-print a JSON document, or select one value with a dotted path prefixed by path::.", parameters: schema("JSON formatting/path query.", { input: stringProp("path::JSON or just JSON.") }, ["input"]) },
  checksum: { description: "Hash text with node:crypto. Use algo::text to choose md5, sha1, sha256, sha384 or sha512; default sha256.", parameters: schema("Hash a string.", { input: stringProp("algo::text or plain text.") }, ["input"]) },
  web_fetch: { description: "Read one public https page through the SSRF policy. No credentials, no private addresses, text only.", parameters: schema("Fetch a public page.", { url: stringProp("The https URL to read.") }, ["url"]) },
  web_search: { description: "Search the public web and return numbered results with titles, URLs and snippets. Cite the results you use as [1], [2].", parameters: schema("Search the web.", { query: stringProp("The search query.") }, ["query"]) },
};

export function toolDefinitions(ids: string[], searchConfigured: boolean, mcpTools: readonly McpToolBinding[] = []): ToolDefinition[] {
  const base = ids
    .filter(id => id !== "web_search" || searchConfigured)
    .map(id => {
      const spec = SCHEMAS[id];
      return spec ? { type: "function" as const, function: { name: id, description: spec.description, parameters: spec.parameters } } : null;
    })
    .filter((definition): definition is ToolDefinition => Boolean(definition));
  // Spec 31c — the seat's discovered MCP read tools ride as free-object function definitions; the
  // executor refuses anything the policy gateway does not allow, and a write always says so.
  const mcp = mcpTools.map(t => ({
    type: "function" as const,
    function: { name: t.name, description: t.description || `MCP tool ${t.name}`, parameters: { type: "object", properties: {}, required: [], additionalProperties: true, description: "Arguments exactly as this MCP tool documents them." } },
  }));
  return [...base, ...mcp];
}

/** Only two matching attempts in one run, regardless of call IDs or object-key ordering. */
const MAX_IDENTICAL_TOOL_REQUESTS = 2;
/** Model turns and individual tool requests are separate limits; a batched call must not bypass the latter. */
const MAX_TOOL_REQUESTS_PER_RUN = 8;
const MAX_REPLY_MODEL_TURNS = 4;

/** A seat may narrow the reply loop's hard model-turn cap, never expand it. Legacy zero
 * still permits one answer turn (it means no teammate summons), subject to existing budget. */
export function toolLoopTurnLimit(seatMaxTurns: number | null | undefined): number {
  return typeof seatMaxTurns === "number" && Number.isFinite(seatMaxTurns)
    ? Math.max(1, Math.min(MAX_REPLY_MODEL_TURNS, Math.trunc(seatMaxTurns)))
    : MAX_REPLY_MODEL_TURNS;
}
function requestKey(call: ToolCall): string {
  const raw = call.function.arguments || "{}";
  let args = raw;
  try {
    args = JSON.stringify(JSON.parse(raw), (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
        : value);
  } catch { /* Malformed arguments can still be compared as the exact original string. */ }
  // Ephemeral digest only: never report the request's raw arguments or digest.
  return createHash("sha256").update(JSON.stringify([call.function.name, args])).digest("hex");
}

const str = (value: unknown): string => typeof value === "string" ? value : "";
const clamp = (value: string, limit: number): string => value.length <= limit ? value : `${value.slice(0, limit)}… truncated at ${limit} characters of ${value.length}`;

export async function executeToolCall(call: ToolCall, allowed: string[], deps: ToolLoopDeps = {}, ledger: CitationLedger = createLedger()): Promise<ToolExecution> {
  const name = call.function.name;
  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(call.function.arguments || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    args = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, output: "The tool arguments were not a JSON object." };
  }
  // Only a binding supplied by discovery can reach the MCP executor; a prefix is never a grant.
  const binding = deps.mcpBindings?.get(name);
  if (binding) {
    if (!deps.mcpExecutor) return { ok: false, output: "Tool " + binding.displayName + " has no MCP executor wired in this context." };
    return deps.mcpExecutor(binding, args);
  }
  if (!allowed.includes(name)) return { ok: false, output: `Tool "${name}" is not granted to this seat.` };

  if (name === "web_fetch") {
    const fetched = await webFetch(str(args.url), { fetchImpl: deps.fetchImpl, lookup: deps.lookup });
    if (!fetched.ok) return { ok: false, output: fetched.error };
    // A page that was read is a source in its own right; without this it could inform the answer
    // and never appear in the list of what the answer stands on.
    const source = addSource(ledger, { title: fetched.title, url: fetched.url });
    return { ok: true, output: source ? `[${source.index}] ${fetched.output}` : fetched.output, sources: source ? [source] : [] };
  }
  if (name === "web_search") {
    if (!deps.searchProfile?.configured) return { ok: false, output: "No search provider is configured on this server." };
    const found = await searchWeb(str(args.query), deps.searchProfile, { fetchImpl: deps.fetchImpl });
    if (!found.ok) return { ok: false, output: found.error };
    // Numbers come from the loop-wide ledger, so two searches never both claim [1].
    const sources = found.results.map(result => addSource(ledger, { title: result.title, url: result.url }));
    const formatted = formatSearchResults(found.results, sources.map(source => source?.index ?? null));
    return { ok: true, output: formatted.text, sources: sources.filter((source): source is CitationSource => Boolean(source)) };
  }

  const inputs: Record<string, string> = {
    calc: str(args.expression),
    now_in_timezone: str(args.instant) ? `${str(args.zone)}@${str(args.instant)}` : str(args.zone),
    json_transform: str(args.input),
    checksum: str(args.input),
  };
  const input = inputs[name];
  if (input === undefined) return { ok: false, output: `Tool "${name}" is not a read-only tool this loop can run.` };
  const result = runLocalTool(name, input);
  return result.ok ? { ok: true, output: clamp(result.output ?? "", 4000) } : { ok: false, output: result.error ?? "The tool refused the input." };
}

/** Preserve the model's partial text while keeping a stop notice outside unclosed reasoning. */
function partialWithNotice(content: string, notice: string): string {
  let partial = content.trim();
  if (partial.startsWith("<think>") && !/<\/think>/i.test(partial)) partial += "\n</think>";
  return `${partial ? partial + "\n\n" : ""}${notice}`;
}

export async function runToolLoop(input: {
  messages: ModelMessage[];
  tools: ToolDefinition[];
  allowed: string[];
  complete: CompleteTurn;
  /** The caller can distinguish a budget refusal from another completion failure. */
  classifyCompletionFailure?: (error: unknown) => ToolLoopCompletionFailure;
  onEvent?: (event: ToolLoopEvent) => void;
  audit?: (detail: string) => void;
  deps?: ToolLoopDeps;
  maxSteps?: number;
  /** Polled between model turns and tool calls: a reader who left must not buy another turn. */
  shouldStop?: () => boolean;
}): Promise<ToolLoopResult> {
  const messages = input.messages;
  const used: string[] = [];
  const ledger = createLedger();
  const attempts = new Map<string, number>();
  // Static grants and dynamic MCP risk checks still apply, but neither can widen the exact
  // function roster offered to this model turn. An undiscovered/unadvertised name is not a call.
  const advertised = new Set(input.tools.map(tool => tool.function.name));
  const maxSteps = Math.max(1, Math.min(8, input.maxSteps ?? MAX_REPLY_MODEL_TURNS));
  let lastContent = "", processedRequests = 0;
  // The report runs on the answer, not on reasoning: a number mentioned while thinking is not a claim.
  const finish = (content: string, partial: boolean, stopped = false, stepLimit = false, repetitionLimit = false, completionFailure?: ToolLoopCompletionFailure): ToolLoopResult => ({
    content,
    used,
    sources: ledger.sources,
    citations: citationReport(splitReasoning(content).answer, ledger.sources),
    partial,
    stopped,
    stepLimit,
    repetitionLimit,
    ...(completionFailure ? { completionFailure } : {}),
  });

  for (let step = 0; step < maxSteps; step++) {
    if (input.shouldStop?.()) return finish(lastContent, true, true);
    let turn: Awaited<ReturnType<CompleteTurn>>;
    try {
      // A completed batch that reached the request ceiling may still be synthesized within the
      // remaining model-turn budget, but the subsequent completion is no longer offered tools.
      turn = await input.complete(messages, processedRequests < MAX_TOOL_REQUESTS_PER_RUN ? input.tools : []);
    } catch (error) {
      if (input.shouldStop?.()) return finish(lastContent, true, true);
      // The caller keeps its ordinary first-turn refusal and its exact error. Once a
      // tool request has been processed, however, throwing away the ledger obscures
      // work already done and can make a budget notice claim that no model ran.
      if (!used.length) throw error;
      const failure = input.classifyCompletionFailure?.(error) ?? "completion";
      const notice = failure === "budget"
        ? "The daily model budget was reached after earlier tool requests were processed. The answer is incomplete."
        : "Could not complete the next model turn after earlier tool requests were processed. The answer is incomplete.";
      return finish(partialWithNotice(lastContent, notice), true, false, false, false, failure);
    }
    lastContent = turn.content;
    if (input.shouldStop?.()) return finish(lastContent, true, true);
    if (!turn.toolCalls.length) return finish(lastContent, false);

    messages.push({ role: "assistant", content: turn.content || null, tool_calls: turn.toolCalls });
    for (const call of turn.toolCalls) {
      // A tool already under way is finished — its result is real and half a command is worse than
      // none — but nothing new is started after the reader leaves.
      if (input.shouldStop?.()) return finish(lastContent, true, true);
      if (processedRequests >= MAX_TOOL_REQUESTS_PER_RUN) {
        return {
          ...finish(partialWithNotice(lastContent, "Stopped after " + MAX_TOOL_REQUESTS_PER_RUN + " processed tool requests. Remaining requests were not executed; the answer is incomplete."), true, false, true),
          toolRequestLimit: true,
        };
      }
      const key = requestKey(call);
      const tries = attempts.get(key) ?? 0;
      if (tries >= MAX_IDENTICAL_TOOL_REQUESTS) {
        // A repeated batch is incomplete; no further calls or misleading execution events.
        return finish(partialWithNotice(lastContent, "Stopped before a third identical tool request. The two earlier requests were processed; this duplicate was not executed and the answer is incomplete. Try a different approach or refine the task."), true, false, false, true);
      }
      attempts.set(key, tries + 1);
      // Count requests that are processed even when refused or unadvertised; a stream of invalid
      // requests must not buy unlimited work. The used/evidence ledger remains execution-specific.
      processedRequests++;
      if (!advertised.has(call.function.name)) {
        const refusal = "The requested tool was not advertised for this reply and was not executed.";
        messages.push({ role: "tool", tool_call_id: call.id, content: "Tool error: " + refusal });
        input.audit?.("Unadvertised tool request: refused (not offered)");
        input.onEvent?.({ type: "tool", name: "Unadvertised tool", status: "failed", detail: refusal });
        continue;
      }
      const displayName = input.deps?.mcpBindings?.get(call.function.name)?.displayName ?? call.function.name;
      input.onEvent?.({ type: "tool", name: displayName, status: "running" });
      const started = Date.now();
      const result = await executeToolCall(call, input.allowed, input.deps, ledger);
      used.push(displayName);
      messages.push({ role: "tool", tool_call_id: call.id, content: result.ok ? result.output : `Tool error: ${result.output}` });
      input.audit?.(`${displayName}: ${result.ok ? "ok" : "refused"} (${Date.now() - started}ms)`);
      input.onEvent?.({ type: "tool", name: displayName, status: result.ok ? "completed" : "failed", detail: result.ok ? undefined : result.output });
    }
  }

  return finish(partialWithNotice(lastContent, `Stopped after ${maxSteps} model turns without a final answer. The answer is incomplete.`), true, false, true);
}
