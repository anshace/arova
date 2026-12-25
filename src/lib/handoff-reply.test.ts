import { test } from "node:test";
import assert from "node:assert/strict";
import { receiveUnaryHandoff } from "./handoff-reply.ts";

const metadata = { provider: "target", model: "target-model", authoredBy: "target-id", authoredByName: "Target", handoffFrom: "Sender", reason: "specialist" };
const json = (content: string, usage?: { prompt_tokens: number; completion_tokens: number }, finish_reason = "stop") =>
  Response.json({ choices: [{ message: { content }, finish_reason }], ...(usage ? { usage } : {}) });
function fixture(request: () => Promise<Response>) {
  const billed: [number, number, boolean][] = [];
  let calls = 0;
  return {
    run: () => receiveUnaryHandoff({
      request: () => { calls++; return request(); },
      inputTokens: 79, metadata,
      recordUsage: async (input, output, exact) => { billed.push([input, output, exact]); },
    }),
    billed, calls: () => calls,
  };
}

test("unary handoff is attributed to the receiving seat and billed once from its reported usage", async () => {
  const f = fixture(async () => json("Specialist answer", { prompt_tokens: 91, completion_tokens: 5 }));
  assert.deepEqual(await f.run(), { content: "Specialist answer", kind: "message", metadata });
  assert.deepEqual(f.billed, [[91, 5, true]]);
  assert.equal(f.calls(), 1);
});

test("handoff without counts estimates the target prompt/text and preserves the output limit warning", async () => {
  const f = fixture(async () => json("abcdefgh", undefined, "length"));
  assert.deepEqual(await f.run(), { content: "abcdefgh", kind: "message", metadata: { ...metadata, incomplete: true, truncated: true } });
  assert.deepEqual(f.billed, [[79, 2, false]]);
});

test("target provider failure before response returns a generic attributed notice and no invented charge", async () => {
  const f = fixture(async () => { throw new Error("private upstream body"); });
  const result = await f.run();
  assert.equal(result.kind, "provider_error");
  assert.deepEqual(result.metadata, metadata);
  assert.doesNotMatch(JSON.stringify(result), /private upstream body/);
  assert.deepEqual(f.billed, []);
  assert.equal(f.calls(), 1);
});

test("unreadable successful response records one observed call with no invented output", async () => {
  const f = fixture(async () => new Response("malformed private body"));
  const result = await f.run();
  assert.equal(result.kind, "provider_error");
  assert.doesNotMatch(JSON.stringify(result), /malformed private body/);
  assert.deepEqual(f.billed, [[79, 0, false]]);
});

test("successful response without text preserves reported counts, not tokens for its notice", async () => {
  const f = fixture(async () => json("", { prompt_tokens: 0, completion_tokens: 0 }));
  assert.equal((await f.run()).kind, "provider_error");
  assert.deepEqual(f.billed, [[0, 0, true]]);
});
