import { test } from "node:test";
import assert from "node:assert/strict";
import { receiveBriefReport } from "./brief-report.ts";

const encoder = new TextEncoder();
const frame = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n";
const delta = (content: string) => frame({ choices: [{ delta: { content } }] });
const usage = (input: number, output: number) => frame({ choices: [], usage: { prompt_tokens: input, completion_tokens: output } });
const finish = (reason: string) => frame({ choices: [{ delta: {}, finish_reason: reason }] });

function response(chunks: string[], options: { fail?: boolean; onCancel?: () => void } = {}) {
  let i = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(encoder.encode(chunks[i++]));
      else if (options.fail) controller.error(new Error("upstream private detail"));
      else controller.close();
    },
    cancel() { options.onCancel?.(); },
  }, { highWaterMark: 0 }));
}

type Input = Parameters<typeof receiveBriefReport>[0];
type Interrupted = Parameters<Input["persistInterrupted"]>[0];
function fixture(overrides: Partial<Input> = {}) {
  const posts: Interrupted[] = [], billed: [number, number, boolean][] = [], deltas: string[] = [];
  let calls = 0;
  const input: Input = {
    request: async () => response([]),
    stopped: () => false,
    onText: text => { deltas.push(text); },
    inputTokens: 32,
    metadata: { provider: "example", model: "test" },
    partialContext: { usedPeers: ["Researcher"], memory: { ids: ["memory-1"], count: 1 } },
    recordUsage: async (input, output, exact) => { billed.push([input, output, exact]); },
    persistInterrupted: async report => { posts.push(report); },
    ...overrides,
  };
  const request = input.request;
  input.request = () => { calls++; return request(); };
  return { read: () => receiveBriefReport(input), posts, billed, deltas, calls: () => calls };
}

test("provider reader error saves deltas, preserves reported usage and never retries", async () => {
  const f = fixture({ request: async () => response([delta("First "), delta("part"), usage(47, 13)], { fail: true }) });
  assert.equal(await f.read(), null);
  assert.deepEqual(f.deltas, ["First ", "part"]);
  assert.equal(f.calls(), 1);
  assert.deepEqual(f.billed, [[47, 13, true]]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].status, "FAILED");
  assert.equal(f.posts[0].reply.content, "First part");
  assert.equal(f.posts[0].reply.kind, "message");
  assert.deepEqual(f.posts[0].reply.metadata, { provider: "example", model: "test", usedPeers: ["Researcher"], memory: { ids: ["memory-1"], count: 1 }, incomplete: true });
  assert.match(f.posts[0].summary, /partial/);
  assert.doesNotMatch(JSON.stringify(f.posts), /upstream private detail/);
});

test("interrupted completion without a usage frame records one estimate for actual deltas", async () => {
  const f = fixture({ request: async () => response([delta("abcdefgh")], { fail: true }) });
  assert.equal(await f.read(), null);
  assert.deepEqual(f.billed, [[32, 2, false]]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].reply.content, "abcdefgh");
  assert.equal(f.posts[0].reply.metadata.incomplete, true);
});

test("an abort while the SSE body is waiting for its next frame stores partial output as cancelled", async () => {
  const abort = new AbortController();
  let waiting!: () => void;
  const nextRead = new Promise<void>(r => { waiting = r; });
  let n = 0;
  const body = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      abort.signal.addEventListener("abort", () => controller.error(new Error("private abort detail")), { once: true });
    },
    pull(controller) {
      if (n++ === 0) controller.enqueue(encoder.encode(delta("Displayed")));
      else waiting();
    },
  }, { highWaterMark: 0 }));
  const f = fixture({ request: async () => body, stopped: () => abort.signal.aborted });
  const pending = f.read();
  await nextRead;
  abort.abort();
  assert.equal(await pending, null);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].status, "CANCELLED");
  assert.equal(f.posts[0].reply.content, "Displayed");
  assert.equal(f.posts[0].reply.metadata.incomplete, true);
  assert.equal(f.posts[0].reply.metadata.stopped, true);
  assert.doesNotMatch(JSON.stringify(f.posts), /private abort detail/);
  assert.deepEqual(f.billed, [[32, 3, false]]);
  assert.equal(f.calls(), 1);
});

test("reader stop between frames cancels the body and retains the real usage if received", async () => {
  let stopped = false, cancelled = false;
  const f = fixture({
    request: async () => response([usage(0, 0) + delta("part"), delta("not reached")], { onCancel: () => { cancelled = true; } }),
    stopped: () => stopped,
    onText: () => { stopped = true; },
  });
  assert.equal(await f.read(), null);
  assert.equal(cancelled, true);
  assert.equal(f.posts[0].status, "CANCELLED");
  assert.equal(f.posts[0].reply.content, "part");
  assert.deepEqual(f.billed, [[0, 0, true]]);
});

test("failure before any successful completion response does not charge a failure notice", async () => {
  const f = fixture({ request: async () => { throw new Error("secret provider body"); } });
  assert.equal(await f.read(), null);
  assert.deepEqual(f.billed, []);
  assert.equal(f.calls(), 1);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].status, "FAILED");
  assert.equal(f.posts[0].reply.kind, "provider_error");
  assert.equal(f.posts[0].reply.metadata.incomplete, undefined);
  assert.doesNotMatch(JSON.stringify(f.posts), /secret provider body/);
});

test("stop while waiting for response is cancelled, not a provider error or a made-up completion", async () => {
  const abort = new AbortController();
  const f = fixture({
    request: () => new Promise((_, reject) => abort.signal.addEventListener("abort", () => reject(new Error("private stop")), { once: true })),
    stopped: () => abort.signal.aborted,
  });
  const pending = f.read();
  abort.abort();
  assert.equal(await pending, null);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].status, "CANCELLED");
  assert.equal(f.posts[0].reply.kind, "channel_gap");
  assert.match(f.posts[0].reply.content, /No report text arrived/);
  assert.deepEqual(f.billed, []);
});

test("a stopped reader does not start a report request", async () => {
  const f = fixture({ stopped: () => true });
  assert.equal(await f.read(), null);
  assert.equal(f.calls(), 0);
  assert.equal(f.posts[0].status, "CANCELLED");
  assert.deepEqual(f.billed, []);
});

test("empty successful response records one observed call, not an invented output", async () => {
  const f = fixture({ request: async () => response([]) });
  assert.equal(await f.read(), null);
  assert.equal(f.posts[0].status, "FAILED");
  assert.equal(f.posts[0].reply.kind, "provider_error");
  assert.deepEqual(f.billed, [[32, 0, false]]);
});

test("complete output keeps normal report path and records the reported usage only once", async () => {
  const wire = delta("Full report") + finish("stop") + usage(51, 8).trimEnd();
  const f = fixture({ request: async () => response([wire.slice(0, 23), wire.slice(23)]) });
  assert.deepEqual(await f.read(), { text: "Full report", finish: "stop" });
  assert.deepEqual(f.posts, []);
  assert.deepEqual(f.billed, [[51, 8, true]]);
  assert.deepEqual(f.deltas, ["Full report"]);
  assert.equal(f.calls(), 1);
});

test("length finish stays explicit for the existing output-budget warning", async () => {
  const f = fixture({ request: async () => response([delta("Limited"), finish("length")]) });
  assert.deepEqual(await f.read(), { text: "Limited", finish: "length" });
  assert.deepEqual(f.billed, [[32, 2, false]]);
  assert.deepEqual(f.posts, []);
});

test("a clean EOF without a terminal marker is only a partial brief", async () => {
  const f = fixture({ request: async () => response([delta("Partial report"), usage(7, 3)]) });
  assert.equal(await f.read(), null);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].status, "FAILED");
  assert.equal(f.posts[0].reply.metadata.incomplete, true);
  assert.equal(f.posts[0].reply.content, "Partial report");
  assert.deepEqual(f.billed, [[7, 3, true]]);
});

test("a compatible provider's DONE sentinel closes a response even without a finish reason", async () => {
  const f = fixture({ request: async () => response([delta("Finished report") + "data: [DO", "NE]\n\n"]) });
  assert.deepEqual(await f.read(), { text: "Finished report", finish: "" });
  assert.deepEqual(f.posts, []);
  assert.equal(f.billed.length, 1);
});
