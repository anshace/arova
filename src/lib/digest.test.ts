import { test } from "node:test";
import assert from "node:assert/strict";
import { digestSections, renderDigest } from "./digest.ts";

/** Spec 44 — the digest is model-free and sectioned; a quiet day states itself. */

const facts = (over: Record<string, unknown> = {}) => ({
  attention: [], paused: [], deadLettered: [], pendingApprovals: 0,
  queue: { workerLive: false, pending: 0 },
  evalDrift: [], sinceLabel: null, ...over,
}) as Parameters<typeof digestSections>[0];

test("urgent attention gets its own section ahead of the rest", () => {
  const s = digestSections(facts({ attention: [
    { title: "watch paused", severity: "urgent", body: "3 failures in a row" },
    { title: "page changed", severity: "attention", body: "the release page moved" },
  ] }));
  assert.equal(s[0].heading, "Needs you now");
  assert.equal(s[1].heading, "Attention");
});

test("a dead-lettered job quotes its recorded error, not a guess", () => {
  const s = digestSections(facts({ deadLettered: [{ kind: "trigger_brief", lastError: "The run ended failed." }] }));
  assert.match(s[0].lines[0], /trigger_brief — The run ended failed/);
});

test("the quiet day is stated, not skipped: only the queue section, saying so", () => {
  const text = renderDigest("Hex", facts(), new Date("2026-11-23T08:00:00Z"));
  assert.match(text, /Everything the ladder watches is quiet/);
});

test("actionable approvals prevent a false quiet-day summary and disclose only the count", () => {
  const text = renderDigest("Hex", facts({ pendingApprovals: 2 }), new Date("2026-11-23T08:00:00Z"));
  assert.match(text, /2 approval\(s\) still actionable/);
  assert.doesNotMatch(text, /Everything the ladder watches is quiet/);
});

test("no live worker is named as the reason work waits", () => {
  const s = digestSections(facts({ queue: { workerLive: false, pending: 4 } }));
  assert.match(s[s.length - 1].lines[0], /No live worker — 4 queued job/);
});

test("a live worker states the same queue honestly", () => {
  const s = digestSections(facts({ queue: { workerLive: true, pending: 2 } }));
  assert.match(s[s.length - 1].lines[0], /worker is live; 2 job/);
});

test("eval drift is named with its own numbers", () => {
  const drifted = digestSections(facts({ evalDrift: [{ suite: "Weekly baseline", passRate: 0.5, previous: 0.9 }] }));
  assert.match(drifted[0].lines[0], /Weekly baseline: 50% \(was 90%\)/);
  // A suite at its gate never reaches this function: the worker filters drift before passing it,
  // because the gate is the operator's env (EVAL_GATE_MIN_PASS), not a constant of this module.
});
