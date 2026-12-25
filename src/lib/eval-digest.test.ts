import { test } from "node:test";
import assert from "node:assert/strict";
import { collectEvalDigestEvidence, EVAL_DIGEST_HISTORY_LIMIT } from "./eval-digest.ts";

const names = new Map([["a", "Daily baseline"]]);
const row = (values: Partial<Parameters<typeof collectEvalDigestEvidence>[0][number]> = {}) => ({ suiteId: "a", status: "COMPLETE", passed: 1, failed: 0, skipped: 0, errored: 0, ...values });

test("newest unscored run is not replaced by older perfect scored history", () => {
  const evidence = collectEvalDigestEvidence([row({ status: "SKIPPED", passed: 0, skipped: 2 }), row()], names, undefined);
  assert.equal(evidence.drift.length, 0);
  assert.deepEqual(evidence.gaps, [{ suite: "Daily baseline", scored: 0, passRate: null, previous: 1, skipped: 2, errored: 0, stopDetail: null }]);
});

test("perfect scored subset still has explicit coverage gap for errors, skips or ceiling", () => {
  for (const latest of [row({ errored: 1 }), row({ skipped: 1 }), row({ status: "STOPPED_AT_CEILING" }), row({ status: "STOPPED_EARLY" })]) {
    const evidence = collectEvalDigestEvidence([latest], names, undefined);
    assert.equal(evidence.drift.length, 0);
    assert.equal(evidence.gaps.length, 1);
    assert.equal(evidence.gaps[0].passRate, 1);
    assert.equal(evidence.gaps[0].scored, 1);
  }
});

test("matched complete benchmarks compare across unscored rows, legacy comparisons stay unknown", () => {
  const match={benchmarkCaseId:"a".repeat(64),benchmarkContextId:"b".repeat(64),expectedTaskCount:2,availableTaskCount:2};
  assert.equal(collectEvalDigestEvidence([row({failed:1}),row()],names,"0").drift.length,0);
  const evidence = collectEvalDigestEvidence([row({ ...match, failed: 1 }), row({ status: "SKIPPED", passed: 0, skipped: 1 }), row({...match,passed:2})], names, "0");
  assert.deepEqual(evidence.drift, [{ suite: "Daily baseline", passRate: 0.5, scored: 2, previous: 1 }]);
  assert.equal(evidence.gaps.length, 0, "older skip does not imply newest run known incomplete");
});

test("explicit zero gate is respected and malformed threshold is visible without exposing its value", () => {
  const latest = row({ failed: 1 });
  assert.equal(collectEvalDigestEvidence([latest], names, "0").drift.length, 0);
  assert.equal(collectEvalDigestEvidence([latest], names, "0.9").drift.length, 1);
  const invalid = collectEvalDigestEvidence([latest, row()], names, "BAD_PRIVATE_CONFIG");
  assert.equal(invalid.gateInvalid, true);
  assert.equal(invalid.drift.length, 0, "no threshold and no matching benchmark identity");
  assert.doesNotMatch(JSON.stringify(invalid), /BAD_PRIVATE_CONFIG/);
  assert.equal(collectEvalDigestEvidence([latest], names, "1.1").drift.length, 0, "invalid threshold not treated as a numerical target");
});

test("bounded sample does not pretend quiet or absent suites have verified coverage", () => {
  const history = [...Array.from({ length: EVAL_DIGEST_HISTORY_LIMIT }, () => row()), row({ suiteId: "b", status: "SKIPPED", passed: 0, skipped: 1 })];
  const evidence = collectEvalDigestEvidence(history, new Map([["a", "Daily"], ["b", "Quiet suite"]]), undefined);
  assert.equal(evidence.sampledRuns, EVAL_DIGEST_HISTORY_LIMIT);
  assert.equal(evidence.unrepresentedSuites, 1);
  assert.equal(evidence.gaps.length, 0, "older out-of-sample row not used as current evidence");
  assert.equal(collectEvalDigestEvidence([], names, undefined).unrepresentedSuites, 1);
});

test("persisted intended/available task counts reveal missing coverage even on COMPLETE perfect scored subset", () => {
  const partial = row({ expectedTaskCount: 2, availableTaskCount: 1 });
  const evidence = collectEvalDigestEvidence([partial], names, undefined);
  assert.equal(evidence.gaps.length, 1);
  assert.deepEqual(evidence.gaps[0].coverage, { expected: 2, available: 1, scored: 1, missing: 1, unstarted: 0, complete: false });
  const full = row({ expectedTaskCount: 1, availableTaskCount: 1 });
  assert.equal(collectEvalDigestEvidence([full], names, undefined).gaps.length, 0);
  const legacy = row({ expectedTaskCount: null, availableTaskCount: null });
  assert.equal(collectEvalDigestEvidence([legacy], names, undefined).gaps.length, 0, "unknown legacy coverage is not reconstructed from current suite");
});

test("a persisted CI gate failure stays visible when the current threshold was lowered", () => {
  const latest = row({ passed: 4, failed: 1, expectedTaskCount: 5, availableTaskCount: 5, trigger: "ci", gateThreshold: 0.9, gateRequireComplete: true, gateVerdict: "FAIL" });
  const evidence = collectEvalDigestEvidence([latest], names, "0.5");
  assert.equal(evidence.drift.length, 0);
  assert.equal(evidence.gaps.length, 0);
  assert.deepEqual(evidence.storedGateFailures, [{ suite: "Daily baseline", gate: { threshold: 0.9, requireComplete: true, verdict: "FAIL" } }]);
});

test("digest distinguishes an explicit early stop from historically ambiguous recorded ceiling stops", () => {
  const early = collectEvalDigestEvidence([row({ status: "STOPPED_EARLY", passed: 0, errored: 1 })], names, undefined);
  assert.match(early.gaps[0].stopDetail ?? "", /stopped early.*halted further work/);
  assert.doesNotMatch(early.gaps[0].stopDetail ?? "", /ceiling/);
  const old = collectEvalDigestEvidence([row({ status: "STOPPED_AT_CEILING", passed: 0, skipped: 1 })], names, undefined);
  assert.match(old.gaps[0].stopDetail ?? "", /recorded ceiling stop.*older runs.*other halts/);
});
