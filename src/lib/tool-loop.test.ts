import { test } from "node:test";
import assert from "node:assert/strict";
import { executeToolCall, runToolLoop, toolDefinitions, toolLoopMetadata, toolLoopTurnLimit } from "./tool-loop.ts";
import { loadSearchProfile } from "./web-search.ts";

const call = (name: string, args: Record<string, unknown>, id = "call-1") => ({ id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } });

test("search is offered only when a provider is configured", () => {
  assert.deepEqual(toolDefinitions(["calc", "web_search"], false).map(t => t.function.name), ["calc"]);
  assert.deepEqual(toolDefinitions(["calc", "web_search"], true).map(t => t.function.name), ["calc", "web_search"]);
});

test("a local tool executes from the model's arguments", async () => {
  const result = await executeToolCall(call("calc", { expression: "2 + 3 * 4" }), ["calc"]);
  assert.equal(result.ok, true);
  assert.equal(result.output, "14");
});

test("an unknown or ungranted tool is refused, not executed", async () => {
  const unknown = await executeToolCall(call("run_command", { command: "rm -rf /" }), ["calc"]);
  assert.equal(unknown.ok, false);
  assert.match(unknown.output, /not granted/);
  const bad = await executeToolCall({ ...call("calc", {}), function: { name: "calc", arguments: "not json" } }, ["calc"]);
  assert.equal(bad.ok, false);
  assert.match(bad.output, /JSON object/);
});

test("search returns numbered text and sources", async () => {
  const result = await executeToolCall(call("web_search", { query: "q" }), ["web_search"], {
    searchProfile: loadSearchProfile({ SEARCH_PROVIDER: "searxng", SEARCH_BASE_URL: "https://search.example" }),
    fetchImpl: async () => new Response(JSON.stringify({ results: [{ title: "A", url: "https://a.example", content: "alpha" }] }), { status: 200 }),
  });
  assert.equal(result.ok, true);
  assert.match(result.output, /\[1\] A/);
  assert.deepEqual(result.sources, [{ index: 1, title: "A", url: "https://a.example" }]);
});

test("two searches share one numbering, so [3] is the page the model actually read", async () => {
  const queries: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL) => {
    const query = new URL(String(input)).searchParams.get("q");
    queries.push(String(query));
    const results = query === "first"
      ? [{ title: "A", url: "https://a.example", content: "alpha" }, { title: "B", url: "https://b.example", content: "beta" }]
      : [{ title: "C", url: "https://c.example", content: "gamma" }, { title: "A", url: "https://a.example", content: "alpha again" }];
    return new Response(JSON.stringify({ results }), { status: 200 });
  };
  let turn = 0;
  const toolOutputs: string[] = [];
  const result = await runToolLoop({
    messages: [{ role: "user", content: "research" }],
    tools: toolDefinitions(["web_search"], true),
    allowed: ["web_search"],
    deps: { searchProfile: loadSearchProfile({ SEARCH_PROVIDER: "searxng", SEARCH_BASE_URL: "https://search.example" }), fetchImpl },
    complete: async messages => {
      turn++;
      const last = messages[messages.length - 1];
      if (last.role === "tool") toolOutputs.push(String(last.content));
      if (turn === 1) return { content: "", toolCalls: [call("web_search", { query: "first" }, "call-1")] };
      if (turn === 2) return { content: "", toolCalls: [call("web_search", { query: "second" }, "call-2")] };
      return { content: "C is the answer [3], A agrees [1], and nothing supports [9].", toolCalls: [] };
    },
  });
  assert.deepEqual(queries, ["first", "second"]);
  assert.match(toolOutputs[1], /\[3\] C/, "the second search continues the numbering");
  assert.match(toolOutputs[1], /\[1\] A/, "a page seen before keeps its number");
  assert.deepEqual(result.sources.map(source => source.url), ["https://a.example", "https://b.example", "https://c.example"]);
  assert.deepEqual(result.citations, { cited: [1, 3], unresolved: [9], uncited: [2] });
});

test("a fetched page is a numbered source too, with the URL that was actually read", async () => {
  let turn = 0;
  const result = await runToolLoop({
    messages: [{ role: "user", content: "read it" }],
    tools: toolDefinitions(["web_fetch"], false),
    allowed: ["web_fetch"],
    deps: {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async () => new Response("<html><title>Doc</title><body>Hello world</body></html>", { status: 200, headers: { "content-type": "text/html" } }),
    },
    complete: async () => {
      turn++;
      return turn === 1
        ? { content: "", toolCalls: [call("web_fetch", { url: "https://example.com/doc" })] }
        : { content: "The page says hello [1].", toolCalls: [] };
    },
  });
  assert.deepEqual(result.sources, [{ index: 1, title: "Doc", url: "https://example.com/doc" }]);
  assert.deepEqual(result.citations, { cited: [1], unresolved: [], uncited: [] });
});

test("the loop executes a tool, feeds the result back, then returns the final answer", async () => {
  let turn = 0;
  const events: string[] = [];
  const result = await runToolLoop({
    messages: [{ role: "user", content: "what is 2+3?" }],
    tools: toolDefinitions(["calc"], false),
    allowed: ["calc"],
    complete: async () => {
      turn++;
      return turn === 1
        ? { content: "", toolCalls: [call("calc", { expression: "2+3" })] }
        : { content: "The answer is 5.", toolCalls: [] };
    },
    onEvent: event => events.push(`${event.name}:${event.status}`),
    audit: () => {},
  });
  assert.equal(result.content, "The answer is 5.");
  assert.deepEqual(result.used, ["calc"]);
  assert.equal(result.partial, false);
  assert.deepEqual(events, ["calc:running", "calc:completed"]);
});

test("the loop is bounded and says it stopped", async () => {
  const result = await runToolLoop({
    messages: [{ role: "user", content: "loop" }],
    tools: toolDefinitions(["calc"], false),
    allowed: ["calc"],
    maxSteps: 2,
    complete: async () => ({ content: "", toolCalls: [call("calc", { expression: "1+1" })] }),
  });
  assert.equal(result.partial, true);
  assert.match(result.content, /Stopped after 2 model turns/);
  assert.equal(result.used.length, 2);
  assert.equal(result.stepLimit, true, "the step cap is named as itself, not as the output-token budget");
});

test("a stop is not a step-cap event", async () => {
  const result = await runToolLoop({
    messages: [{ role: "user", content: "go" }],
    tools: toolDefinitions(["calc"], false),
    allowed: ["calc"],
    maxSteps: 2,
    shouldStop: () => true,
    complete: async () => ({ content: "partial", toolCalls: [] }),
  });
  assert.equal(result.stopped, true);
  assert.equal(result.stepLimit, false);
});

test("a reader who leaves stops the loop before the next model call is paid for", async () => {
  let calls = 0;
  let stop = false;
  const result = await runToolLoop({
    messages: [{ role: "user", content: "go" }],
    tools: toolDefinitions(["calc"], false),
    allowed: ["calc"],
    shouldStop: () => stop,
    complete: async () => {
      calls++;
      return { content: "", toolCalls: [call("calc", { expression: "1+1" })] };
    },
    // The tool that was already running is finished (so its result is real), then the loop stops.
    audit: () => { stop = true; },
  });
  assert.equal(calls, 1, "the second model turn is never requested");
  assert.equal(result.stopped, true);
  assert.deepEqual(result.used, ["calc"], "the running tool is not torn in half");
  assert.equal(result.partial, true);
});

test("a tool error is fed back to the model, which can recover", async () => {
  let turn = 0;
  const seen: string[] = [];
  const result = await runToolLoop({
    messages: [{ role: "user", content: "try" }],
    tools: toolDefinitions(["calc"], false),
    allowed: ["calc"],
    complete: async messages => {
      turn++;
      if (turn === 1) return { content: "", toolCalls: [call("calc", { expression: "1/0" })] };
      seen.push(String(messages[messages.length - 1].content));
      return { content: "I could not divide by zero.", toolCalls: [] };
    },
    audit: () => {},
  });
  assert.equal(result.content, "I could not divide by zero.");
  assert.match(seen[0], /division by zero/i);
});

// Spec 31c — MCP tools reach the loop only through the caller's executor.

test("an mcp: tool call is delegated to the executor, verbatim", async () => {
  const seen: { name: string; args: Record<string, unknown> }[] = [];
  let turn = 0;
  const result = await runToolLoop({
    messages: [{ role: "user", content: "look it up" }],
    tools: toolDefinitions([], false, [{ name: "mcp:docs:search", description: "Search the docs" }]),
    allowed: [],
    deps: { mcpExecutor: async (name, args) => { seen.push({ name, args }); return { ok: true, output: "42 results" }; } },
    complete: async () => {
      turn++;
      if (turn === 1) return { content: "", toolCalls: [call("mcp:docs:search", { q: "queues" })] };
      return { content: "42 results", toolCalls: [] };
    },
    audit: () => {},
  });
  assert.deepEqual(seen, [{ name: "mcp:docs:search", args: { q: "queues" } }], "the executor owns the vault, the policy decision and the audit row");
  assert.equal(result.content, "42 results");
});

test("an mcp: call with no executor wired refuses honestly", async () => {
  let toolFeedback = "";
  let turn = 0;
  const result = await runToolLoop({
    messages: [{ role: "user", content: "look it up" }],
    tools: toolDefinitions([], false, [{ name: "mcp:docs:search", description: "" }]),
    allowed: [],
    complete: async messages => {
      turn++;
      if (turn === 1) return { content: "", toolCalls: [call("mcp:docs:search", {})] };
      const last = messages[messages.length - 1];
      if (last.role === "tool") toolFeedback = String(last.content);
      return { content: "I could not look it up.", toolCalls: [] };
    },
    audit: () => {},
  });
  assert.match(toolFeedback, /no MCP executor wired/i);
  assert.equal(result.content, "I could not look it up.");
});

test("mcp tool definitions ride as free-object function definitions", () => {
  const defs = toolDefinitions(["calc"], false, [{ name: "mcp:docs:search", description: "" }]);
  const mcp = defs.find(d => d.function.name === "mcp:docs:search");
  assert.ok(mcp, "the mcp tool is in the set");
  assert.equal((mcp!.function.parameters as Record<string, unknown>).additionalProperties, true, "arguments are the tool's own shape");
});

test("three requests for the same tool and canonical nested arguments pause before the third executes", async () => {
  let turns = 0, executed = 0;
  const events: string[] = [], audit: string[] = [];
  const secret = "fixture-key-must-not-be-logged";
  const name = "mcp:docs:search";
  const args = { query: { term: secret, limit: 2 }, flags: ["a", "b"] };
  const reordered = { flags: ["a", "b"], query: { limit: 2, term: secret } };
  const result = await runToolLoop({
    messages: [{ role: "user", content: "look it up" }],
    tools: toolDefinitions([], false, [{ name, description: "Search" }]),
    allowed: [],
    deps: { mcpExecutor: async () => { executed++; return { ok: true, output: "same" }; } },
    complete: async () => {
      turns++;
      return { content: turns === 3 ? "<think>Still working..." : "", toolCalls: [
        { ...call(name, args, String(turns)), function: { name, arguments: JSON.stringify(turns === 2 ? reordered : args, null, 2) } },
      ] };
    },
    onEvent: e => events.push(e.status),
    audit: detail => audit.push(detail),
  });
  assert.equal(turns, 3);
  assert.equal(executed, 2);
  assert.deepEqual(result.used, [name, name]);
  assert.equal(result.partial, true);
  assert.equal(result.repetitionLimit, true);
  assert.equal(result.stopped, false, "not a stop by the reader");
  assert.equal(result.stepLimit, false, "not the ordinary step cap");
  assert.match(result.content, /Stopped before a third identical tool request/);
  assert.match(result.content, /<\/think>/, "the explanation must be outside open reasoning");
  assert.deepEqual(events, ["running", "completed", "running", "completed"]);
  assert.equal(audit.length, 2, "the blocked third request was not recorded as an execution");
  assert.doesNotMatch(result.content + audit.join(" "), new RegExp(secret));
});

test("the guard stops a repeated batch before any later request in that batch", async () => {
  const name = "mcp:docs:search";
  const seen: unknown[] = [];
  const result = await runToolLoop({
    messages: [],
    tools: toolDefinitions([], false, [{ name, description: "Search" }]), allowed: [],
    deps: { mcpExecutor: async (_name, args) => { seen.push(args); return { ok: true, output: "same" }; } },
    complete: async () => ({ content: "", toolCalls: [
      call(name, { q: "same" }, "a"), call(name, { q: "same" }, "b"), call(name, { q: "same" }, "c"), call(name, { q: "later" }, "d"),
    ] }),
  });
  assert.deepEqual(seen, [{ q: "same" }, { q: "same" }]);
  assert.equal(result.repetitionLimit, true);
});

test("distinct nested values, array order and tool names do not count as repeated arguments", async () => {
  const seen: unknown[] = [];
  const calls = [
    call("mcp:docs:search", { nested: { value: 1 }, list: [1, 2] }, "1"),
    call("mcp:docs:search", { nested: { value: 2 }, list: [1, 2] }, "2"),
    call("mcp:docs:search", { nested: { value: 1 }, list: [2, 1] }, "3"),
    call("mcp:docs:other", { nested: { value: 1 }, list: [1, 2] }, "4"),
    call("mcp:docs:other", { nested: { value: 1 }, list: [1, 2] }, "5"),
  ];
  let turn = 0;
  const result = await runToolLoop({
    messages: [],
    tools: toolDefinitions([], false, [{ name: "mcp:docs:search", description: "Search" }, { name: "mcp:docs:other", description: "Other" }]),
    allowed: [],
    deps: { mcpExecutor: async (name, args) => { seen.push([name, args]); return { ok: true, output: "ok" }; } },
    complete: async () => ++turn === 1 ? { content: "", toolCalls: calls } : { content: "Done", toolCalls: [] },
  });
  assert.equal(seen.length, 5);
  assert.equal(result.content, "Done");
  assert.equal(result.repetitionLimit, false);
  assert.equal(result.partial, false);
});

test("repetition counters reset for each run", async () => {
  for (let i = 0; i < 2; i++) {
    let turn = 0;
    const result = await runToolLoop({
      messages: [],
      tools: toolDefinitions(["calc"], false), allowed: ["calc"],
      complete: async () => ++turn <= 2 ? { content: "", toolCalls: [call("calc", { expression: "1+1" }, String(turn))] } : { content: "2", toolCalls: [] },
    });
    assert.equal(result.content, "2");
    assert.equal(result.repetitionLimit, false);
    assert.equal(result.used.length, 2);
  }
});

test("tool-loop metadata carries selected memory IDs and counts alongside source citations", () => {
  const result = {
    content: "Answer [1].", used: ["web_fetch"], sources: [{ index: 1, title: "Doc", url: "https://example.com" }],
    citations: { cited: [1], unresolved: [], uncited: [] },
    partial: false, stopped: false, stepLimit: false, repetitionLimit: false,
  };
  const memory = { count: 2, ids: ["m1", "m2"], chars: 42, line: "from 2 org memories · 42 chars", internalText: "private note content" };
  const metadata = toolLoopMetadata(result, { name: "test", model: "model" }, { peer: { name: "Reviewer" }, question: "Check this" }, memory);
  assert.deepEqual(metadata.memory, { count: 2, ids: ["m1", "m2"], chars: 42, line: memory.line });
  assert.deepEqual(metadata.sources, result.sources);
  assert.deepEqual(metadata.citations, result.citations);
  assert.deepEqual(metadata.toolsUsed, result.used);
  assert.deepEqual(metadata.consulted, [{ name: "Reviewer", question: "Check this" }]);
  assert.doesNotMatch(JSON.stringify(metadata), /private note content/);
  assert.equal(metadata.incomplete, undefined);
});

test("tool-loop metadata omits empty recall and preserves distinct stop reasons", () => {
  const result = {
    content: "Partial", used: [], sources: [], citations: { cited: [], unresolved: [], uncited: [] },
    partial: true, stopped: false, stepLimit: false, repetitionLimit: false,
  };
  const profile = { name: "test", model: "model" };
  const empty = { count: 0, ids: [], chars: 0, line: null };
  const repetitions = toolLoopMetadata({ ...result, repetitionLimit: true }, profile, null, empty);
  assert.equal(repetitions.memory, undefined);
  assert.equal(repetitions.incomplete, true);
  assert.equal(repetitions.repetitionLimit, true);
  assert.equal(repetitions.stepLimit, undefined);
  assert.equal(repetitions.truncated, undefined);
  assert.equal(repetitions.stopped, undefined);
  const steps = toolLoopMetadata({ ...result, stepLimit: true }, profile, null, empty);
  assert.equal(steps.stepLimit, true);
  assert.equal(steps.truncated, undefined);
  const reader = toolLoopMetadata({ ...result, stopped: true }, profile, null, empty);
  assert.equal(reader.stopped, true);
  assert.equal(reader.truncated, undefined);
  const truncated = toolLoopMetadata(result, profile, null, empty);
  assert.equal(truncated.truncated, true);
});

test("a failed follow-up model turn preserves earlier tool sources and does not retry", async () => {
  let turns = 0, searches = 0;
  const events: string[] = [];
  const result = await runToolLoop({
    messages: [{ role: "user", content: "Research this" }],
    tools: toolDefinitions(["web_search"], true),
    allowed: ["web_search"],
    deps: {
      searchProfile: loadSearchProfile({ SEARCH_PROVIDER: "searxng", SEARCH_BASE_URL: "https://search.example" }),
      fetchImpl: async () => { searches++; return new Response(JSON.stringify({ results: [{ title: "Source", url: "https://source.example", content: "Evidence" }] })); },
    },
    complete: async () => {
      if (++turns === 1) return { content: "<think>Preparing to search", toolCalls: [call("web_search", { query: "topic" })] };
      throw new Error("private-provider-debug-detail");
    },
    onEvent: e => events.push(e.status),
  });
  assert.equal(turns, 2, "no retry after a completed tool request");
  assert.equal(searches, 1);
  assert.deepEqual(events, ["running", "completed"]);
  assert.equal(result.partial, true);
  assert.equal(result.completionFailure, "completion");
  assert.equal(result.stopped, false);
  assert.equal(result.stepLimit, false);
  assert.equal(result.repetitionLimit, false);
  assert.match(result.content, /Could not complete the next model turn/);
  assert.match(result.content, /answer is incomplete/);
  assert.match(result.content, /<\/think>/, "notice is visible, outside open reasoning");
  assert.doesNotMatch(result.content, /private-provider-debug-detail/);
  assert.deepEqual(result.used, ["web_search"]);
  assert.deepEqual(result.sources, [{ index: 1, title: "Source", url: "https://source.example" }]);
  assert.deepEqual(result.citations, { cited: [], unresolved: [], uncited: [1] });
  const metadata = toolLoopMetadata(result, { name: "fake", model: "model" }, null, { count: 0, ids: [], chars: 0, line: null });
  assert.equal(metadata.completionFailure, "completion");
  assert.equal(metadata.incomplete, true);
  assert.equal(metadata.truncated, undefined);
  assert.deepEqual(metadata.sources, result.sources);
});

test("budget refusal after tool work reports the real partial outcome without repeating the tool", async () => {
  const quota = new Error("private-quota-debug-detail");
  const name = "mcp:docs:search";
  let turns = 0, effects = 0;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions([], false, [{ name, description: "Read" }]), allowed: [],
    deps: { mcpExecutor: async () => { effects++; return { ok: true, output: "result" }; } },
    complete: async () => {
      if (++turns === 1) return { content: "", toolCalls: [call(name, { q: "x" })] };
      throw quota;
    },
    classifyCompletionFailure: error => error === quota ? "budget" : "completion",
  });
  assert.equal(turns, 2);
  assert.equal(effects, 1);
  assert.equal(result.partial, true);
  assert.equal(result.completionFailure, "budget");
  assert.match(result.content, /daily model budget was reached after earlier tool requests/);
  assert.doesNotMatch(result.content, /no model was called|private-quota-debug-detail/i);
  const metadata = toolLoopMetadata(result, { name: "fake", model: "model" }, null, { count: 0, ids: [], chars: 0, line: null });
  assert.equal(metadata.completionFailure, "budget");
  assert.equal(metadata.incomplete, true);
  assert.equal(metadata.truncated, undefined);
});

test("failure before any tool processing propagates the original error", async () => {
  const original = new Error("first completion failed");
  let events = 0;
  await assert.rejects(runToolLoop({
    messages: [], tools: toolDefinitions(["calc"], false), allowed: ["calc"],
    complete: async () => { throw original; },
    onEvent: () => events++,
  }), error => error === original);
  assert.equal(events, 0);
});

test("a reader abort during the follow-up completion remains a stop, not a provider error", async () => {
  let turns = 0, stop = false;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions(["calc"], false), allowed: ["calc"],
    shouldStop: () => stop,
    complete: async () => {
      if (++turns === 1) return { content: "", toolCalls: [call("calc", { expression: "1+1" })] };
      stop = true;
      throw new Error("reader aborted");
    },
  });
  assert.equal(turns, 2);
  assert.deepEqual(result.used, ["calc"]);
  assert.equal(result.stopped, true);
  assert.equal(result.partial, true);
  assert.equal(result.completionFailure, undefined);
});

test("unadvertised MCP names never enter the executor, while exact advertised names still do", async () => {
  const allowedName = "mcp:docs:search";
  const seen: string[] = [], events: string[] = [], audits: string[] = [], feedback: string[] = [];
  let turn = 0;
  const result = await runToolLoop({
    messages: [],
    tools: toolDefinitions([], false, [{ name: allowedName, description: "Search" }]),
    allowed: [],
    deps: { mcpExecutor: async name => { seen.push(name); return { ok: true, output: "Actual evidence" }; } },
    onEvent: e => events.push(e.name + ":" + e.status),
    audit: detail => audits.push(detail),
    complete: async messages => {
      if (++turn === 1) return { content: "", toolCalls: [
        call("mcp:another-server:search", {}, "server"),
        call("mcp:docs:unlisted", {}, "tool"),
        call("mcp:docs:Search", {}, "case"),
        call(allowedName, { q: "allowed" }, "valid"),
      ] };
      feedback.push(...messages.filter(m => m.role === "tool").map(m => String(m.content)));
      return { content: "Answer from the permitted tool.", toolCalls: [] };
    },
  });
  assert.deepEqual(seen, [allowedName]);
  assert.deepEqual(result.used, [allowedName]);
  assert.deepEqual(feedback, [
    "Tool error: The requested tool was not advertised for this reply and was not executed.",
    "Tool error: The requested tool was not advertised for this reply and was not executed.",
    "Tool error: The requested tool was not advertised for this reply and was not executed.",
    "Actual evidence",
  ]);
  assert.deepEqual(events, [
    "Unadvertised tool:failed", "Unadvertised tool:failed", "Unadvertised tool:failed",
    allowedName + ":running", allowedName + ":completed",
  ]);
  assert.equal(audits.filter(x => x.includes("not offered")).length, 3);
  assert.equal(result.partial, false);
});

test("a static grant is not a substitute for the advertised roster", async () => {
  let calls = 0, turns = 0, feedback = "";
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions(["calc"], false), allowed: ["calc", "web_fetch"],
    deps: { fetchImpl: async () => { calls++; throw new Error("must not fetch"); }, lookup: async () => [{ address: "93.184.216.34", family: 4 }] },
    complete: async messages => {
      if (++turns === 1) return { content: "", toolCalls: [call("web_fetch", { url: "https://example.com/" })] };
      feedback = String(messages.at(-1)?.content);
      return { content: "No page was read.", toolCalls: [] };
    },
  });
  assert.equal(calls, 0);
  assert.match(feedback, /not advertised/);
  assert.deepEqual(result.used, []);
  assert.deepEqual(result.sources, []);
});

test("an advertised MCP tool still goes through its existing executor refusal, not a preapproval", async () => {
  const name = "mcp:docs:write";
  let called = 0, turn = 0, feedback = "";
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions([], false, [{ name, description: "Write" }]), allowed: [],
    deps: { mcpExecutor: async received => { assert.equal(received, name); called++; return { ok: false, output: "The policy gateway refused: write requires approval." }; } },
    complete: async messages => {
      if (++turn === 1) return { content: "", toolCalls: [call(name, {})] };
      feedback = String(messages.at(-1)?.content);
      return { content: "Approval is required.", toolCalls: [] };
    },
  });
  assert.equal(called, 1);
  assert.match(feedback, /write requires approval/);
  assert.equal(result.content, "Approval is required.");
});

test("one oversized model batch cannot exceed the hard run-wide tool-request ceiling", async () => {
  const name = "mcp:docs:search";
  const processed: number[] = [], events: string[] = [], audits: string[] = [];
  let modelTurns = 0;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions([], false, [{ name, description: "Read" }]), allowed: [], maxSteps: 1,
    deps: { mcpExecutor: async (_name, args) => { processed.push(Number(args.index)); return { ok: true, output: "recorded" }; } },
    onEvent: e => events.push(e.status),
    audit: detail => audits.push(detail),
    complete: async () => {
      modelTurns++;
      return { content: "Partial text.", toolCalls: Array.from({ length: 20 }, (_, index) => call(name, { index }, String(index))) };
    },
  });
  assert.deepEqual(processed, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(modelTurns, 1);
  assert.equal(events.length, 16);
  assert.equal(audits.length, 8);
  assert.equal(result.used.length, 8);
  assert.equal(result.partial, true);
  assert.equal(result.stepLimit, true);
  assert.equal(result.toolRequestLimit, true);
  assert.match(result.content, /Partial text\.\n\nStopped after 8 processed tool requests/);
  assert.match(result.content, /Remaining requests were not executed/);
  const meta = toolLoopMetadata(result, { name: "fake", model: "model" }, null, { count: 0, ids: [], chars: 0, line: null });
  assert.equal(meta.incomplete, true);
  assert.equal(meta.stepLimit, true);
  assert.equal(meta.toolRequestLimit, true);
});

test("request ceiling spans different batches and model turns", async () => {
  const name = "mcp:docs:search";
  const processed: number[] = [];
  let turns = 0;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions([], false, [{ name, description: "Read" }]), allowed: [],
    deps: { mcpExecutor: async (_name, args) => { processed.push(Number(args.index)); return { ok: true, output: "recorded" }; } },
    complete: async () => {
      const start = turns++ * 3;
      return { content: "", toolCalls: Array.from({ length: 3 }, (_, i) => call(name, { index: start + i }, String(start + i))) };
    },
  });
  assert.equal(turns, 3);
  assert.deepEqual(processed, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(result.toolRequestLimit, true);
  assert.equal(result.repetitionLimit, false);
});

test("exactly reaching the request limit still allows an answer with no tools in the remaining model turn", async () => {
  const name = "mcp:docs:search";
  let processed = 0, turns = 0;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions([], false, [{ name, description: "Read" }]), allowed: [],
    deps: { mcpExecutor: async () => { processed++; return { ok: true, output: "evidence" }; } },
    complete: async (messages, tools) => {
      turns++;
      if (turns === 1) return { content: "", toolCalls: Array.from({ length: 8 }, (_, index) => call(name, { index }, String(index))) };
      assert.equal(messages.filter(m => m.role === "tool").length, 8);
      assert.deepEqual(tools, [], "the final synthesis must not be offered additional tools after the request ceiling");
      return { content: "Complete synthesis", toolCalls: [] };
    },
  });
  assert.equal(turns, 2);
  assert.equal(processed, 8);
  assert.equal(result.partial, false);
  assert.equal(result.toolRequestLimit, undefined);
  assert.equal(result.content, "Complete synthesis");
});

test("unadvertised and refused requests count toward the ceiling without running or inventing evidence", async () => {
  const name = "mcp:docs:search";
  let processed = 0;
  const audits: string[] = [], events: string[] = [];
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions(["calc"], false, [{ name, description: "Read" }]), allowed: [],
    deps: { mcpExecutor: async () => { processed++; return { ok: true, output: "actual evidence" }; } },
    audit: detail => audits.push(detail),
    onEvent: event => events.push(event.name + ":" + event.status),
    complete: async () => ({ content: "", toolCalls: [
      ...Array.from({ length: 6 }, (_, index) => call("mcp:unadvertised:" + index, {}, "hidden-" + index)),
      call("calc", { expression: "2+2" }, "denied-static"),
      call(name, { index: 1 }, "valid"),
      call(name, { index: 2 }, "overflow"),
    ] }),
  });
  assert.equal(processed, 1);
  assert.equal(audits.length, 8);
  assert.equal(events.filter(e => e === "Unadvertised tool:failed").length, 6);
  assert.equal(events.filter(e => e === name + ":running").length, 1);
  assert.deepEqual(result.used, ["calc", name]);
  assert.equal(result.toolRequestLimit, true);
  assert.deepEqual(result.sources, []);
});

test("a reader stop takes precedence over the request limit, before another tool starts", async () => {
  const name = "mcp:docs:search";
  let stop = false, processed = 0;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions([], false, [{ name, description: "Read" }]), allowed: [],
    deps: { mcpExecutor: async () => { if (++processed === 8) stop = true; return { ok: true, output: "actual" }; } },
    shouldStop: () => stop,
    complete: async () => ({ content: "partial", toolCalls: Array.from({ length: 12 }, (_, index) => call(name, { index }, String(index))) }),
  });
  assert.equal(processed, 8);
  assert.equal(result.stopped, true);
  assert.equal(result.stepLimit, false);
  assert.equal(result.toolRequestLimit, undefined);
});

test("source ledger contains only pages actually requested before the hard ceiling", async () => {
  let fetched = 0;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions(["web_search"], true), allowed: ["web_search"],
    deps: {
      searchProfile: loadSearchProfile({ SEARCH_PROVIDER: "searxng", SEARCH_BASE_URL: "https://search.example" }),
      fetchImpl: async () => {
        const n = ++fetched;
        return Response.json({ results: [{ title: "Source " + n, url: "https://source" + n + ".example/", content: "Evidence " + n }] });
      },
    },
    complete: async () => ({ content: "From [1] and [9].", toolCalls: Array.from({ length: 10 }, (_, index) => call("web_search", { query: "topic " + index }, String(index))) }),
  });
  assert.equal(fetched, 8);
  assert.equal(result.sources.length, 8);
  assert.deepEqual(result.sources.map(s => s.index), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(result.citations.cited, [1]);
  assert.deepEqual(result.citations.unresolved, [9]);
  assert.equal(result.toolRequestLimit, true);
});

test("a final model response that arrives after reader stop is not classified as a completed tool-loop answer", async () => {
  let turns = 0, stopped = false;
  const result = await runToolLoop({
    messages: [], tools: toolDefinitions(["calc"], false), allowed: ["calc"],
    shouldStop: () => stopped,
    complete: async () => {
      if (++turns === 1) return { content: "", toolCalls: [call("calc", { expression: "1+1" })] };
      stopped = true;
      return { content: "Answer arrived after stop", toolCalls: [] };
    },
  });
  assert.equal(turns, 2);
  assert.equal(result.stopped, true);
  assert.equal(result.partial, true);
  assert.equal(result.stepLimit, false);
  assert.equal(result.content, "Answer arrived after stop");
});

test("seat Max turns narrows but never raises the hard reply model-turn ceiling", () => {
  assert.equal(toolLoopTurnLimit(1), 1);
  assert.equal(toolLoopTurnLimit(2), 2);
  assert.equal(toolLoopTurnLimit(0), 1, "legacy no-summons still permits one model reply turn");
  assert.equal(toolLoopTurnLimit(null), 4);
  assert.equal(toolLoopTurnLimit(undefined), 4);
  assert.equal(toolLoopTurnLimit(8), 4);
  assert.equal(toolLoopTurnLimit(25), 4);
  assert.equal(toolLoopTurnLimit(NaN), 4);
});

test("a lower seat turn allowance bounds actual model completions independently of the tool-attempt ceiling", async () => {
  const name = "mcp:docs:search";
  for (const [seatLimit, expected] of [[1, 1], [2, 2], [0, 1], [null, 4], [25, 4]] as const) {
    let completions = 0, processed = 0;
    const result = await runToolLoop({
      messages: [], tools: toolDefinitions([], false, [{ name, description: "Read" }]), allowed: [],
      maxSteps: toolLoopTurnLimit(seatLimit),
      deps: { mcpExecutor: async () => { processed++; return { ok: true, output: "evidence" }; } },
      complete: async () => ({ content: "", toolCalls: [call(name, { turn: ++completions }, String(completions))] }),
    });
    assert.equal(completions, expected);
    assert.equal(processed, expected);
    assert.equal(result.partial, true);
    assert.equal(result.stepLimit, true);
    assert.equal(result.toolRequestLimit, undefined);
    assert.match(result.content, /model turns/);
  }
});
