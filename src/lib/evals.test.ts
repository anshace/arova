import { test } from "node:test";
import assert from "node:assert/strict";
import { describeHistoricalEvalRun, scoreEval, summariseEvalResults, summariseEvalTotals } from "./evals.ts";

test("a case-insensitive contiguous fragment passes; whitespace is normalised", () => {
  assert.equal(scoreEval("The answer is   forty-two.", "FORTY-TWO").passed, true);
  assert.equal(scoreEval("The answer is forty two.", "forty-two").passed, false);
});

test("an empty answer or an empty expectation is a failure with a reason", () => {
  assert.match(scoreEval("", "x").detail, /returned no text/);
  assert.match(scoreEval("x", "  ").detail, /No expected answer/);
});

test("the summary excludes skipped attempts from the rate and reports a real median", () => {
  const s = summariseEvalResults([
    { status: "PASS", durationMs: 100 },
    { status: "FAIL", durationMs: 300 },
    { status: "PASS", durationMs: 200 },
    { status: "SKIPPED", durationMs: 0 },
  ]);
  assert.equal(s.attempts, 4);
  assert.equal(s.passed, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.skipped, 1);
  assert.equal(s.passRate, 2 / 3);
  assert.equal(s.medianMs, 200);
});

test("an empty suite is null, not a fabricated 100 percent", () => {
  const s = summariseEvalResults([]);
  assert.equal(s.passRate, null);
  assert.equal(s.medianMs, null);
});

test("attempt breakdown accounts for error and unclassified rows without changing scored rate", () => {
  const records = [
    { status: "PASS", durationMs: 101 }, { status: "FAIL", durationMs: 200 }, { status: "SKIPPED", durationMs: 0 }, { status: "ERROR", durationMs: 9999 }, { status: "UNKNOWN", durationMs: 9999 },
  ];
  const s = summariseEvalResults(records);
  assert.deepEqual(s, { attempts: 5, passed: 1, failed: 1, skipped: 1, errored: 1, scored: 2, unclassified: 1, passRate: 0.5, medianMs: 151 });
  assert.deepEqual(summariseEvalTotals({ attempts: 5, passed: 1, failed: 1, skipped: 1, errored: 1, medianMs: 150.5 }), s);
  assert.equal(summariseEvalResults([{ status: "ERROR", durationMs: 100 }]).passRate, null);
  assert.equal(summariseEvalResults([{ status: "ERROR", durationMs: 100 }]).medianMs, null);
});

test("workspace-level aggregate retains attempts outside the visible result window", () => {
  const s = summariseEvalTotals({ attempts: 1000, passed: 600, failed: 200, skipped: 100, errored: 100, medianMs: 125.5 });
  assert.equal(s.scored, 800);
  assert.equal(s.passRate, 0.75);
  assert.equal(s.attempts, 1000);
  assert.equal(s.errored, 100);
  assert.equal(s.unclassified, 0);
  assert.equal(s.medianMs, 126);
});

test("historical run with perfect scored rate but errors, skips or stopped ceiling is incomplete", () => {
  for (const run of [
    { status: "COMPLETE", passed: 1, failed: 0, skipped: 0, errored: 1 },
    { status: "COMPLETE", passed: 1, failed: 0, skipped: 1, errored: 0 },
    { status: "STOPPED_AT_CEILING", passed: 1, failed: 0, skipped: 0, errored: 0 },
    { status: "STOPPED_EARLY", passed: 1, failed: 0, skipped: 0, errored: 0 },
  ]) {
    const h = describeHistoricalEvalRun(run);
    assert.equal(h.passRate, 1);
    assert.equal(h.evidence, "incomplete");
    assert.match(h.label, /incomplete/);
    assert.equal(h.tone, "waiting");
    assert.match(h.detail, /original task count and gate threshold not recorded/);
  }
});

test("historical COMPLETE and zero-error row is scored-only, never a stored full gate pass", () => {
  const h = describeHistoricalEvalRun({ status: "COMPLETE", passed: 5, failed: 0, skipped: 0, errored: 0 });
  assert.equal(h.label, "5/5 passed");
  assert.equal(h.evidence, "scored-only");
  assert.equal(h.tone, "idle");
  assert.match(h.detail, /recorded attempts only/);
  assert.match(h.detail, /original task count and gate threshold not recorded/);
  const none = describeHistoricalEvalRun({ status: "SKIPPED", passed: 0, failed: 0, skipped: 2, errored: 0 });
  assert.equal(none.evidence, "unscored");
  assert.equal(none.passRate, null);
  assert.equal(none.label, "unscored");
  assert.match(none.detail, /2 skipped/);
});

test("new recorded coverage distinguishes perfect subset with missing tasks from actual full score", () => {
  const run = { status: "COMPLETE", passed: 1, failed: 0, skipped: 0, errored: 0, expectedTaskCount: 2, availableTaskCount: 1, trigger: "queue" };
  const partial = describeHistoricalEvalRun(run);
  assert.equal(partial.evidence, "incomplete");
  assert.equal(partial.passRate, 1);
  assert.match(partial.detail, /1\/2 intended tasks scored.*1 missing.*0 unstarted/);
  assert.equal(partial.gate, null);
  const full = describeHistoricalEvalRun({ ...run, passed: 2, availableTaskCount: 2 });
  assert.equal(full.evidence, "complete");
  assert.match(full.label, /all scored/);
  assert.equal(full.tone, "idle", "a manual/queue run has no stored gate verdict");
  assert.match(full.detail, /no stored CI gate verdict/);
});

test("new CI history displays persisted gate settings, never manufactures them for legacy or manual rows", () => {
  const actual = { status: "COMPLETE", passed: 2, failed: 0, skipped: 0, errored: 0, expectedTaskCount: 2, availableTaskCount: 2, trigger: "ci", gateThreshold: 0, gateRequireComplete: true, gateVerdict: "PASS" };
  const h = describeHistoricalEvalRun(actual);
  assert.equal(h.tone, "ran");
  assert.match(h.label, /gate PASS/);
  assert.match(h.detail, /strict CI gate ≥ 0%: PASS/);
  const legacy = describeHistoricalEvalRun({ ...actual, expectedTaskCount: null, availableTaskCount: null });
  assert.equal(legacy.gate, null);
  assert.equal(legacy.tone, "idle");
  const partial = describeHistoricalEvalRun({ ...actual, passed: 1, availableTaskCount: 1, gateVerdict: "FAIL" });
  assert.equal(partial.tone, "fault");
  assert.match(partial.label, /incomplete.*gate FAIL/);
  assert.equal(describeHistoricalEvalRun({ ...actual, trigger: "person" }).gate, null);
});

test("history displays explicit early halt and preserves ambiguous recorded ceiling status", () => {
  const base = { passed: 0, failed: 0, skipped: 0, errored: 1, expectedTaskCount: 2, availableTaskCount: 2 };
  const early = describeHistoricalEvalRun({ ...base, status: "STOPPED_EARLY" });
  assert.equal(early.evidence, "unscored");
  assert.match(early.label, /stopped early/);
  assert.match(early.detail, /attempt halted further work/);
  assert.doesNotMatch(early.detail, /ceiling stop/);
  const old = describeHistoricalEvalRun({ ...base, status: "STOPPED_AT_CEILING" });
  assert.match(old.label, /recorded ceiling stop/);
  assert.match(old.detail, /older runs.*other halts/);
  assert.equal(old.coverage?.complete, false);
});
