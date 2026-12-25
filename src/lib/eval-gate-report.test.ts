import { test } from "node:test";
import assert from "node:assert/strict";
import { assessEvalGate } from "./eval-gate-config.ts";
import { evalGateReport, evalGateSuiteReport, type EvalGatePolicy } from "./eval-gate-report.ts";
import type { SuiteCounts, SuiteStatus } from "./suite.ts";

const relaxed = { minimumPassRate: 0.9, requireComplete: false };
const strict = { ...relaxed, requireComplete: true };
const counts = (patch: Partial<SuiteCounts> = {}): SuiteCounts => ({ passed: 0, failed: 0, skipped: 0, errored: 0, modelCalls: 0, ...patch });

function suite(c: SuiteCounts, status: SuiteStatus, expectedTasks: number, availableTasks: number, policy: EvalGatePolicy) {
  const assessment = assessEvalGate({ status, counts: c, expectedTasks, threshold: policy.minimumPassRate, requireComplete: policy.requireComplete });
  return evalGateSuiteReport({ suiteId: "s", suiteName: "Fixture suite", historyId: "h", status, counts: c, assessment, availableTasks, skipReason: status === "SKIPPED" ? "unconfigured-model" : null, startedAt: new Date(0), finishedAt: new Date(1) });
}

test("structured suite evidence carries exact recorded identity, score and coverage counts only", () => {
  const row = suite({ ...counts({ passed: 1, errored: 1, modelCalls: 2 }), privateAnswer: "DO_NOT_EXPORT" } as SuiteCounts, "STOPPED_AT_CEILING", 4, 3, strict);
  assert.equal(row.historyId, "h");
  assert.equal(row.suiteId, "s");
  assert.equal(row.expectedTasks, 4);
  assert.equal(row.availableTasks, 3);
  assert.equal(row.missingTasks, 1);
  assert.equal(row.unstartedTasks, 1);
  assert.equal(row.scored, 1);
  assert.equal(row.passRate, 1);
  assert.equal(row.verdict, "FAIL");
  assert.equal(row.finishedAt, "1970-01-01T00:00:00.001Z");
  assert.doesNotMatch(JSON.stringify(row), /DO_NOT_EXPORT|privateAnswer/);
});

test("permissive partial or unscored run can exit zero but never becomes a full pass report", () => {
  const rows = [suite(counts({ passed: 1, modelCalls: 1 }), "COMPLETE", 2, 1, relaxed), suite(counts({ skipped: 2 }), "SKIPPED", 2, 2, relaxed)];
  const report = evalGateReport({ outcome: "completed", policy: relaxed, selectedSuites: 2, suites: rows });
  assert.equal(report.exitCode, 0);
  assert.equal(report.allSuitesPassed, false);
  assert.equal(report.allSuitesFullyScored, false);
  assert.deepEqual(report.summary, { complete: 0, partial: 1, noEvidence: 1, failed: 0 });
});

test("fully scored failed suite is distinct from a full successful strict gate", () => {
  const fail = evalGateReport({ outcome: "completed", policy: strict, selectedSuites: 1, suites: [suite(counts({ passed: 1, failed: 1, modelCalls: 2 }), "COMPLETE", 2, 2, strict)] });
  assert.equal(fail.allSuitesFullyScored, true);
  assert.equal(fail.allSuitesPassed, false);
  assert.equal(fail.exitCode, 1);
  const pass = evalGateReport({ outcome: "completed", policy: strict, selectedSuites: 1, suites: [suite(counts({ passed: 2, modelCalls: 2 }), "COMPLETE", 2, 2, strict)] });
  assert.equal(pass.allSuitesFullyScored, true);
  assert.equal(pass.allSuitesPassed, true);
  assert.equal(pass.exitCode, 0);
  assert.equal(pass.version, 1);
});

test("no selected suites and usage/runtime failures have truthful exit and evidence state", () => {
  for (const policy of [relaxed, strict]) {
    const none = evalGateReport({ outcome: "no-suites", policy, selectedSuites: 0, suites: [] });
    assert.equal(none.exitCode, policy.requireComplete ? 1 : 0);
    assert.equal(none.allSuitesPassed, false);
    assert.equal(none.recordedSuites, 0);
  }
  for (const outcome of ["unmatched-suite", "invalid-options", "invalid-configuration"] as const) {
    const error = evalGateReport({ outcome, policy: null, selectedSuites: null, suites: [] });
    assert.equal(error.exitCode, 2);
    assert.equal(error.allSuitesPassed, false);
  }
  const row = suite(counts({ passed: 2, modelCalls: 2 }), "COMPLETE", 2, 2, relaxed);
  const interrupted = evalGateReport({ outcome: "runtime-error", policy: relaxed, selectedSuites: 2, suites: [row] });
  assert.equal(interrupted.exitCode, 1);
  assert.equal(interrupted.recordedSuites, 1);
  assert.equal(interrupted.allSuitesPassed, false);
  assert.equal(interrupted.outcome, "runtime-error");
  assert.equal(evalGateReport({ outcome: "completed", policy: relaxed, selectedSuites: 2, suites: [row] }).exitCode, 1);
});

test("the version-one report carries STOPPED_EARLY without changing strict gate or counts", () => {
  for (const policy of [relaxed, strict]) {
    const row = suite(counts({ passed: 1, errored: 1, modelCalls: 1 }), "STOPPED_EARLY", 3, 3, policy);
    const report = evalGateReport({ outcome: "completed", policy, selectedSuites: 1, suites: [row] });
    assert.equal(report.version, 1);
    assert.equal(row.status, "STOPPED_EARLY");
    assert.equal(row.unstartedTasks, 1);
    assert.equal(row.counts.modelCalls, 1);
    assert.equal(row.verdict, policy.requireComplete ? "FAIL" : "PARTIAL");
    assert.equal(report.exitCode, policy.requireComplete ? 1 : 0);
    assert.equal(report.allSuitesFullyScored, false);
    assert.equal(report.allSuitesPassed, false);
  }
});
