import { test } from "node:test";
import assert from "node:assert/strict";
import { digestSections, renderDigest } from "./digest.ts";
import { collectEvalDigestEvidence } from "./eval-digest.ts";

/** Spec 44 — the digest is model-free and sectioned; a quiet day states itself. */

const facts = (over: Record<string, unknown> = {}) => ({
  attention: [], paused: [], deadLettered: [], pendingApprovals: 0,
  queue: { workerLive: false, pending: 0 },
  evalEvidence: collectEvalDigestEvidence([], new Map(), undefined), sinceLabel: null, ...over,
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

test("eval drift names measured score, previous score, and bounded sample", () => {
  const match={benchmarkCaseId:"a".repeat(64),benchmarkContextId:"b".repeat(64),expectedTaskCount:10,availableTaskCount:10};
  const evalEvidence = collectEvalDigestEvidence([
    { ...match, suiteId: "suite", status: "COMPLETE", passed: 5, failed: 5, skipped: 0, errored: 0 },
    { ...match, suiteId: "suite", status: "COMPLETE", passed: 9, failed: 1, skipped: 0, errored: 0 },
  ], new Map([["suite", "Weekly baseline"]]), undefined);
  const sections = digestSections(facts({ evalEvidence }));
  assert.match(sections.find(s => s.heading === "Eval scores to review")?.lines[0] ?? "", /Weekly baseline: 50% of 10 scored \(was 90% of scored on the same benchmark\)/);
  assert.match(sections.find(s => s.heading === "Eval evidence")?.lines.join(" ") ?? "", /up to 60.*do not prove full coverage/);
});

test("newer unscored coverage gap is visible with older score labeled prior, not a quiet digest", () => {
  const evalEvidence = collectEvalDigestEvidence([
    { suiteId: "suite", status: "SKIPPED", passed: 0, failed: 0, skipped: 2, errored: 0 },
    { suiteId: "suite", status: "COMPLETE", passed: 2, failed: 0, skipped: 0, errored: 0 },
  ], new Map([["suite", "Weekly baseline"], ["other", "Quiet suite"]]), "PRIVATE_INVALID");
  const text = renderDigest("Fixture", facts({ evalEvidence }), new Date("2026-11-23T08:00:00Z"));
  assert.match(text, /Weekly baseline: latest run unscored · 2 skipped/);
  assert.match(text, /prior scored rate 100% \(not current\)/);
  assert.match(text, /EVAL_GATE_MIN_PASS is invalid/);
  assert.match(text, /1 configured suite\(s\) not represented/);
  assert.match(text, /2 newest stored suite run\(s\), up to 60/);
  assert.doesNotMatch(text, /Eval scores to review:|Everything the ladder watches is quiet|PRIVATE_INVALID/);
});

test("partial perfect score, errored count and ceiling are rendered as incomplete evidence", () => {
  const evalEvidence = collectEvalDigestEvidence([
    { suiteId: "suite", status: "STOPPED_AT_CEILING", passed: 1, failed: 0, skipped: 0, errored: 1 },
  ], new Map([["suite", "Partial suite"]]), "0");
  const text = renderDigest("Fixture", facts({ evalEvidence }), new Date("2026-11-23T08:00:00Z"));
  assert.match(text, /latest run incomplete \(100% of 1 scored\).*1 errored.*recorded ceiling stop.*older runs.*other halts/);
  assert.doesNotMatch(text, /Eval scores to review:|full pass/i);
});

test("new stored intended count makes otherwise perfect COMPLETE subset visibly missing", () => {
  const evalEvidence = collectEvalDigestEvidence([
    { suiteId: "suite", status: "COMPLETE", passed: 1, failed: 0, skipped: 0, errored: 0, expectedTaskCount: 2, availableTaskCount: 1 },
  ], new Map([["suite", "Missing task suite"]]), "0.9");
  const text = renderDigest("Fixture", facts({ evalEvidence }), new Date("2026-11-23T08:00:00Z"));
  assert.match(text, /latest run incomplete \(100% of 1 scored\).*1\/2 intended scored.*1 missing.*0 unstarted/);
  assert.match(text, /Legacy history may lack original task totals/);
});

test("digest distinguishes historical recorded failed gate from today's lower threshold", () => {
  const evalEvidence = collectEvalDigestEvidence([
    { suiteId: "suite", status: "COMPLETE", passed: 4, failed: 1, skipped: 0, errored: 0, expectedTaskCount: 5, availableTaskCount: 5, trigger: "ci", gateThreshold: 0.9, gateRequireComplete: true, gateVerdict: "FAIL" },
  ], new Map([["suite", "Stored gate fixture"]]), "0.5");
  const text = renderDigest("Fixture", facts({ evalEvidence }), new Date("2026-11-23T08:00:00Z"));
  assert.match(text, /Stored gate fixture: recorded strict CI gate \(threshold 0.9\): FAIL/);
  assert.match(text, /Drift uses the current threshold, not a stored gate verdict/);
  assert.doesNotMatch(text, /Eval scores to review:|Everything the ladder watches is quiet/);
});

test("an explicitly halted eval suite is not reported as cost-ceiling exhaustion", () => {
  const evalEvidence = collectEvalDigestEvidence([
    { suiteId: "suite", status: "STOPPED_EARLY", passed: 0, failed: 0, skipped: 0, errored: 1, expectedTaskCount: 2, availableTaskCount: 2 },
  ], new Map([["suite", "Early stop fixture"]]), undefined);
  const text = renderDigest("Fixture", facts({ evalEvidence }), new Date("2026-11-23T08:00:00Z"));
  assert.match(text, /Early stop fixture: latest run unscored.*1 errored.*1 unstarted.*stopped early/);
  assert.doesNotMatch(text, /ceiling|Everything the ladder watches is quiet|full pass/i);
});
