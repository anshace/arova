import { test } from "node:test";
import assert from "node:assert/strict";
import { attemptConsultation, consultationFailureMessages, consultationNotice, withConsultationFailure } from "./consultation.ts";
import { receiveUnaryCompletion, type ModelMessage } from "./model-gateway.ts";

const failure = { name: "Researcher", question: "What changed?" };

test("successful consultation supplies real evidence without an unavailable notice", async () => {
  let called = 0;
  const result = await attemptConsultation({ ...failure, request: async () => { called++; return "Actual peer reply"; } });
  assert.deepEqual(result, { status: "answered", answer: "Actual peer reply" });
  assert.equal(called, 1);
  const reply = { content: "lead", metadata: { consulted: [{ name: failure.name }] } };
  assert.equal(withConsultationFailure(reply, null), reply);
});

test("failed and empty consultation yields only unavailable context, never raw exception or a retry", async () => {
  let called = 0;
  const error = await attemptConsultation({ ...failure, request: async () => { called++; throw new Error("secret upstream body"); } });
  assert.deepEqual(error, { status: "unavailable", failure });
  assert.equal(called, 1);
  assert.doesNotMatch(JSON.stringify(error), /secret upstream body/);
  const empty = await attemptConsultation({ ...failure, request: async () => "  " });
  assert.deepEqual(empty, { status: "unavailable", failure });
});

test("a stop before or during consultation never becomes an unavailable-peer fallback", async () => {
  let calls = 0, stopped = true;
  const before = await attemptConsultation({ ...failure, stopped: () => stopped, request: async () => { calls++; return "reply"; } });
  assert.deepEqual(before, { status: "stopped" });
  assert.equal(calls, 0);
  stopped = false;
  const during = await attemptConsultation({ ...failure, stopped: () => stopped, request: async () => { calls++; stopped = true; throw new Error("abort"); } });
  assert.deepEqual(during, { status: "stopped" });
  assert.equal(calls, 1);
  stopped = false;
  const after = await attemptConsultation({ ...failure, stopped: () => stopped, request: async () => { stopped = true; return "arrived when stopped"; } });
  assert.deepEqual(after, { status: "stopped" });
});

test("application-authored notice and lead prompt disclose that no teammate evidence exists", () => {
  const chat: ModelMessage[] = [{ role: "user", content: "Original request" }];
  assert.equal(consultationFailureMessages(chat, null), chat);
  const prompted = consultationFailureMessages(chat, failure);
  assert.equal(chat.length, 1);
  assert.equal(prompted[0], chat[0]);
  assert.match(String(prompted[1].content), /Researcher did not provide an answer/);
  assert.match(String(prompted[1].content), /Do not claim that this teammate answered/);
  const reply = { content: "Lead's own answer.", metadata: { provider: "lead", memory: { count: 1, ids: ["m1"] } } };
  const presented = withConsultationFailure(reply, failure);
  assert.equal(presented.content, consultationNotice(failure) + "\n\n" + reply.content);
  assert.deepEqual(presented.metadata, { ...reply.metadata, consultationFailed: failure });
  assert.equal((presented.metadata as Record<string, unknown>).consulted, undefined);
  assert.equal(reply.content, "Lead's own answer.");
});

test("failed consultation context can decorate a lead error or quota without claiming a lead answer", () => {
  const reply = { kind: "provider_error", content: "The lead's provider did not answer.", metadata: { provider: "lead" } };
  const shown = withConsultationFailure(reply, failure);
  assert.equal(shown.kind, "provider_error");
  assert.match(shown.content, /No contribution from that teammate is used\./);
  assert.match(shown.content, /The lead's provider did not answer\./);
  assert.deepEqual((shown.metadata as Record<string, unknown>).consultationFailed, failure);
});

test("a successful peer HTTP response with no text retains reported usage, rather than billing a fallback notice", async () => {
  const billed: [number, number, boolean][] = [];
  const result = await receiveUnaryCompletion({
    request: async () => Response.json({ choices: [{ message: { content: "" } }], usage: { prompt_tokens: 39, completion_tokens: 0 } }),
    inputTokens: 25,
    recordUsage: async (input, output, exact) => { billed.push([input, output, exact]); },
  });
  assert.deepEqual(result, { status: "failed", text: "", finish: "" });
  assert.deepEqual(billed, [[39, 0, true]]);
});

test("a rejected peer request has no invented successful-response charge", async () => {
  const billed: unknown[] = [];
  const result = await receiveUnaryCompletion({
    request: async () => { throw new Error("private upstream"); },
    inputTokens: 25,
    recordUsage: async (...usage) => { billed.push(usage); },
  });
  assert.deepEqual(result, { status: "failed", text: "", finish: "" });
  assert.deepEqual(billed, []);
});
