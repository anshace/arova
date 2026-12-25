import { test } from "node:test";
import assert from "node:assert/strict";
import { receiveChatCompletion } from "./chat-stream.ts";

const encoder = new TextEncoder();
const frame = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n";
const delta = (text: string) => frame({ choices: [{ delta: { content: text } }] });
const usage = (input: number, output: number) => frame({ choices: [], usage: { prompt_tokens: input, completion_tokens: output } });
const finish = (reason: string) => frame({ choices: [{ delta: {}, finish_reason: reason }] });
function response(chunks: string[], fail = false) {
  let i = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(encoder.encode(chunks[i++]));
      else if (fail) controller.error(new Error("private upstream details"));
      else controller.close();
    },
  }, { highWaterMark: 0 }));
}

type Input = Parameters<typeof receiveChatCompletion>[0];
type Reply = Parameters<Input["persistInterrupted"]>[0];
function fixture(opts: Partial<Input> = {}) {
  const stored: Reply[] = [], billed: [number, number, boolean][] = [], deltas: string[] = [];
  let stops = 0, requests = 0;
  const input: Input = {
    request: async () => response([]),
    stopped: () => false,
    onText: text => { deltas.push(text); },
    inputTokens: 32,
    metadata: { provider: "direct", model: "model-a", memory: { count: 1, ids: ["m1"] }, consulted: [{ name: "Researcher", question: "What changed?" }] },
    persistInterrupted: async reply => { stored.push(reply); },
    noteStopped: async () => { stops++; },
    recordUsage: async (input, output, exact) => { billed.push([input, output, exact]); },
    ...opts,
  };
  const request = input.request;
  input.request = () => { requests++; return request(); };
  return { read: () => receiveChatCompletion(input), stored, billed, deltas, requests: () => requests, stops: () => stops };
}

test("direct reader failure retains the displayed partial reply, memory and consult context, and exact usage", async () => {
  const f = fixture({ request: async () => response([delta("First "), delta("part"), usage(39, 8)], true) });
  assert.equal(await f.read(), null);
  assert.deepEqual(f.deltas, ["First ", "part"]);
  assert.equal(f.requests(), 1);
  assert.deepEqual(f.billed, [[39, 8, true]]);
  assert.equal(f.stored.length, 1);
  assert.deepEqual(f.stored[0], { content: "First part", kind: "message", metadata: {
    provider: "direct", model: "model-a", memory: { count: 1, ids: ["m1"] },
    consulted: [{ name: "Researcher", question: "What changed?" }], incomplete: true,
  } });
  assert.doesNotMatch(JSON.stringify(f.stored), /private upstream details/);
  assert.equal(f.stops(), 0);
});

test("handoff partial failure retains the target attribution and one estimated usage record", async () => {
  const metadata = { provider: "target", model: "model-b", authoredBy: "target-id", authoredByName: "Target", handoffFrom: "Sender", reason: "specialist" };
  const f = fixture({ request: async () => response([delta("abcdefgh")], true), metadata, inputTokens: 91 });
  assert.equal(await f.read(), null);
  assert.deepEqual(f.billed, [[91, 2, false]]);
  assert.deepEqual(f.stored, [{ content: "abcdefgh", kind: "message", metadata: { ...metadata, incomplete: true } }]);
  assert.equal(f.requests(), 1);
});

test("aborting while waiting for the next frame stores the partial as stopped, not provider failure", async () => {
  const abort = new AbortController();
  let wait!: () => void;
  const nextRead = new Promise<void>(r => { wait = r; });
  let n = 0;
  const body = new Response(new ReadableStream<Uint8Array>({
    start(controller) { abort.signal.addEventListener("abort", () => controller.error(new Error("private abort details")), { once: true }); },
    pull(controller) {
      if (n++ === 0) controller.enqueue(encoder.encode(usage(12, 3) + delta("Shown")));
      else wait();
    },
  }, { highWaterMark: 0 }));
  const f = fixture({ request: async () => body, stopped: () => abort.signal.aborted });
  const pending = f.read();
  await nextRead;
  abort.abort();
  assert.equal(await pending, null);
  assert.equal(f.stored[0].content, "Shown");
  assert.equal(f.stored[0].metadata.incomplete, true);
  assert.equal(f.stored[0].metadata.stopped, true);
  assert.deepEqual(f.billed, [[12, 3, true]]);
  assert.equal(f.stops(), 0);
});

test("stop before a response has no fabricated answer or usage; it leaves the stop audit", async () => {
  const abort = new AbortController();
  const f = fixture({
    request: () => new Promise((_, reject) => abort.signal.addEventListener("abort", () => reject(new Error("private detail")), { once: true })),
    stopped: () => abort.signal.aborted,
  });
  const pending = f.read();
  abort.abort();
  assert.equal(await pending, null);
  assert.deepEqual(f.stored, []);
  assert.deepEqual(f.billed, []);
  assert.equal(f.stops(), 1);
});

test("successful response stopped before text records observed usage without inventing an answer", async () => {
  const abort = new AbortController();
  let wait!: () => void;
  const nextRead = new Promise<void>(r => { wait = r; });
  const body = new Response(new ReadableStream<Uint8Array>({
    start(controller) { abort.signal.addEventListener("abort", () => controller.error(new Error("abort")), { once: true }); },
    pull() { wait(); },
  }, { highWaterMark: 0 }));
  const f = fixture({ request: async () => body, stopped: () => abort.signal.aborted });
  const pending = f.read();
  await nextRead;
  abort.abort();
  assert.equal(await pending, null);
  assert.deepEqual(f.stored, []);
  assert.deepEqual(f.billed, [[32, 0, false]]);
  assert.equal(f.stops(), 1);
});

test("pre-response failure stores a generic notice, not upstream detail or artificial usage", async () => {
  const f = fixture({ request: async () => { throw new Error("secret upstream body"); } });
  assert.equal(await f.read(), null);
  assert.equal(f.stored.length, 1);
  assert.equal(f.stored[0].kind, "provider_error");
  assert.doesNotMatch(JSON.stringify(f.stored), /secret upstream body/);
  assert.deepEqual(f.billed, []);
  assert.equal(f.requests(), 1);
});

test("complete handoff without usage gets the actual target prompt estimate and no interruption row", async () => {
  const f = fixture({ request: async () => response([delta("complete"), finish("stop")]), metadata: { provider: "target" }, inputTokens: 91 });
  assert.deepEqual(await f.read(), { text: "complete", finish: "stop" });
  assert.deepEqual(f.billed, [[91, 2, false]]);
  assert.deepEqual(f.stored, []);
  assert.equal(f.stops(), 0);
});

test("normal direct reply preserves reported usage and existing length finish flag", async () => {
  const f = fixture({ request: async () => response([delta("limited"), finish("length"), usage(41, 9)]) });
  assert.deepEqual(await f.read(), { text: "limited", finish: "length" });
  assert.deepEqual(f.billed, [[41, 9, true]]);
  assert.deepEqual(f.stored, []);
});

test("a successful response with no assistant text is a failure and counts the completion, not the notice", async () => {
  const f = fixture({ request: async () => response([finish("stop"), usage(5, 0)]) });
  assert.equal(await f.read(), null);
  assert.equal(f.stored[0].kind, "provider_error");
  assert.deepEqual(f.billed, [[5, 0, true]]);
});
