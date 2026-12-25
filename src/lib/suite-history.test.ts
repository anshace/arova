import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSuiteRunHistoryValues, readSuiteCoverage, readSuiteGate } from "./suite-history.ts";
import { runSuiteTasks, type SuiteCounts, type SuiteStatus } from "./suite.ts";

const counts = (patch: Partial<SuiteCounts> = {}): SuiteCounts => ({ passed: 0, failed: 0, skipped: 0, errored: 0, modelCalls: 0, ...patch });
const core = (status: SuiteStatus, c: SuiteCounts, expectedTaskCount: number, availableTaskCount: number) => ({
  workspaceId: "fixture-workspace", suiteId: "fixture-suite", status, counts: c,
  expectedTaskCount, availableTaskCount, startedAt: new Date(0), finishedAt: new Date(100),
});

test("manual and queue history writers capture original task counts and leave gate evidence null", () => {
  for (const trigger of ["person", "queue"] as const) {
    const values = buildSuiteRunHistoryValues({ ...core("COMPLETE", counts({ passed: 2, failed: 1, modelCalls: 3 }), 3, 3), trigger });
    assert.equal(values.trigger, trigger);
    assert.equal(values.expectedTaskCount, 3);
    assert.equal(values.availableTaskCount, 3);
    assert.equal(values.gateThreshold, null);
    assert.equal(values.gateRequireComplete, null);
    assert.equal(values.gateVerdict, null);
    assert.deepEqual(readSuiteCoverage(values), { expected: 3, available: 3, scored: 3, missing: 0, unstarted: 0, complete: true });
    assert.equal(readSuiteGate(values), null, "coverage alone is not a recorded gate verdict");
  }
});

test("manual/queue history distinguishes deleted task, ceiling and skipped/error outcomes", () => {
  for (const trigger of ["person", "queue"] as const) {
    const missing = buildSuiteRunHistoryValues({ ...core("COMPLETE", counts({ passed: 1, modelCalls: 1 }), 2, 1), trigger });
    assert.deepEqual(readSuiteCoverage(missing), { expected: 2, available: 1, scored: 1, missing: 1, unstarted: 0, complete: false });
    const ceiling = buildSuiteRunHistoryValues({ ...core("STOPPED_AT_CEILING", counts({ passed: 1, errored: 1, modelCalls: 2 }), 4, 3), trigger });
    assert.deepEqual(readSuiteCoverage(ceiling), { expected: 4, available: 3, scored: 1, missing: 1, unstarted: 1, complete: false });
    const skipped = buildSuiteRunHistoryValues({ ...core("SKIPPED", counts({ skipped: 2 }), 2, 2), trigger });
    assert.deepEqual(readSuiteCoverage(skipped), { expected: 2, available: 2, scored: 0, missing: 0, unstarted: 0, complete: false });
  }
});

test("CI history records actual strict/permissive policy and verdict, including zero threshold", () => {
  const full = buildSuiteRunHistoryValues({ ...core("COMPLETE", counts({ passed: 2, modelCalls: 2 }), 2, 2), trigger: "ci", gateThreshold: 0, gateRequireComplete: true });
  assert.deepEqual(readSuiteGate(full), { threshold: 0, requireComplete: true, verdict: "PASS" });
  for (const strict of [false, true]) {
    const partial = buildSuiteRunHistoryValues({ ...core("COMPLETE", counts({ passed: 1, modelCalls: 1 }), 2, 1), trigger: "ci", gateThreshold: 0.9, gateRequireComplete: strict });
    assert.deepEqual(readSuiteGate(partial), { threshold: 0.9, requireComplete: strict, verdict: strict ? "FAIL" : "PARTIAL" });
    const skipped = buildSuiteRunHistoryValues({ ...core("SKIPPED", counts({ skipped: 1 }), 2, 1), trigger: "ci", gateThreshold: 0.9, gateRequireComplete: strict });
    assert.deepEqual(readSuiteGate(skipped), { threshold: 0.9, requireComplete: strict, verdict: strict ? "FAIL" : "NO_EVIDENCE" });
  }
});

test("legacy and rollback-written rows remain unknown regardless of apparently perfect score", () => {
  const legacy = { status: "COMPLETE", trigger: "ci", passed: 2, failed: 0, skipped: 0, errored: 0 };
  assert.equal(readSuiteCoverage(legacy), null);
  assert.equal(readSuiteCoverage({ ...legacy, expectedTaskCount: null, availableTaskCount: null }), null);
  assert.equal(readSuiteGate(legacy), null);
  assert.equal(readSuiteGate({ ...legacy, gateThreshold: 0, gateRequireComplete: true, gateVerdict: "PASS" }), null);
});

test("writers and readers refuse inconsistent coverage or misleading stored positive gate evidence", () => {
  assert.throws(() => buildSuiteRunHistoryValues({ ...core("COMPLETE", counts({ passed: 2, modelCalls: 2 }), 1, 1), trigger: "person" }), /coverage counts/);
  assert.throws(() => buildSuiteRunHistoryValues({ ...core("COMPLETE", counts({ passed: 1, modelCalls: 1 }), 1, 1), trigger: "ci", gateThreshold: NaN, gateRequireComplete: true }), /gate settings/);
  const partial = buildSuiteRunHistoryValues({ ...core("COMPLETE", counts({ passed: 1, modelCalls: 1 }), 2, 1), trigger: "ci", gateThreshold: 0.9, gateRequireComplete: true });
  assert.equal(readSuiteGate({ ...partial, gateVerdict: "PASS" }), null);
  assert.equal(readSuiteGate({ ...partial, trigger: "person" }), null);
  assert.equal(readSuiteCoverage({ ...partial, availableTaskCount: 3 }), null);
});

test("manual and queued writer values retain snapshot counts from the real bounded suite loop", async () => {
  const expectedIds = ["available-a", "missing-task", "available-b"];
  const availableIds = ["available-a", "available-b"];
  for (const trigger of ["person", "queue"] as const) {
    const started: string[] = [];
    const outcome = await runSuiteTasks(availableIds, 1, async id => {
      started.push(id);
      return { status: "PASS", called: true };
    });
    assert.deepEqual(started, ["available-a"]);
    const values = buildSuiteRunHistoryValues({ ...core(outcome.status, outcome.counts, expectedIds.length, availableIds.length), trigger });
    assert.deepEqual(readSuiteCoverage(values), { expected: 3, available: 2, scored: 1, missing: 1, unstarted: 1, complete: false });
    assert.equal(readSuiteGate(values), null);
  }
});

test("all history writers record STOPPED_EARLY with unchanged incomplete coverage and gate semantics", async () => {
  const tasks = ["first", "halt", "never"];
  const started: string[] = [];
  const outcome = await runSuiteTasks(tasks, 5, async task => {
    started.push(task);
    return task === "first" ? { status: "PASS", called: true } : { status: "ERROR", called: false, halt: true };
  });
  assert.deepEqual(started, ["first", "halt"]);
  assert.equal(outcome.status, "STOPPED_EARLY");
  const input = core(outcome.status, outcome.counts, 3, 3);
  const coverage = { expected: 3, available: 3, scored: 1, missing: 0, unstarted: 1, complete: false };
  for (const trigger of ["person", "queue"] as const) {
    const values = buildSuiteRunHistoryValues({ ...input, trigger });
    assert.equal(values.status, "STOPPED_EARLY");
    assert.equal(values.modelCalls, 1);
    assert.deepEqual(readSuiteCoverage(values), coverage);
    assert.equal(readSuiteGate(values), null);
  }
  for (const strict of [false, true]) {
    const values = buildSuiteRunHistoryValues({ ...input, trigger: "ci", gateThreshold: 0.9, gateRequireComplete: strict });
    assert.equal(values.status, "STOPPED_EARLY");
    assert.deepEqual(readSuiteCoverage(values), coverage);
    assert.deepEqual(readSuiteGate(values), { threshold: 0.9, requireComplete: strict, verdict: strict ? "FAIL" : "PARTIAL" });
    assert.equal(readSuiteGate({ ...values, gateVerdict: "PASS" }), null);
  }
  const legacy = buildSuiteRunHistoryValues({ ...input, status: "STOPPED_AT_CEILING", trigger: "person" });
  assert.equal(legacy.status, "STOPPED_AT_CEILING", "historical status is not rewritten");
  assert.deepEqual(readSuiteCoverage(legacy), coverage);
});
