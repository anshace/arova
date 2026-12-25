import { test } from "node:test";
import assert from "node:assert/strict";
import { assessEvalGate, evalGateThreshold, parseEvalGateArgs, summariseEvalGate, EVAL_GATE_DEFAULT_PASS } from "./eval-gate-config.ts";
import type { SuiteCounts, SuiteStatus } from "./suite.ts";

const counts = (patch: Partial<SuiteCounts> = {}): SuiteCounts => ({ passed: 0, failed: 0, skipped: 0, errored: 0, modelCalls: 0, ...patch });
const assess = (status: SuiteStatus, c: SuiteCounts, expectedTasks: number, requireComplete = false, threshold = 0.9) =>
  assessEvalGate({ status, counts: c, expectedTasks, threshold, requireComplete });

test("eval gate arguments reject typos, missing selectors and duplicate switches", () => {
  assert.deepEqual(parseEvalGateArgs([]), { ok: true, options: { requireComplete: false, json: false, help: false } });
  assert.deepEqual(parseEvalGateArgs(["--require-complete", "--suite", "My suite"]), { ok: true, options: { requireComplete: true, json: false, help: false, suiteName: "My suite" } });
  assert.deepEqual(parseEvalGateArgs(["--help"]), { ok: true, options: { requireComplete: false, json: false, help: true } });
  assert.deepEqual(parseEvalGateArgs(["--json", "--require-complete"]), { ok: true, options: { requireComplete: true, json: true, help: false } });
  for (const args of [["--json", "--json"], ["--suite"], ["--suite", ""], ["--suite", "--require-complete"], ["--suite", "x", "--suite", "y"], ["--require-complete", "--require-complete"], ["--unknown"]]) assert.equal(parseEvalGateArgs(args).ok, false);
});

test("eval gate threshold defaults and refuses out of range or malformed settings", () => {
  assert.equal(evalGateThreshold(undefined), EVAL_GATE_DEFAULT_PASS);
  assert.equal(evalGateThreshold("  "), EVAL_GATE_DEFAULT_PASS);
  assert.equal(evalGateThreshold("0"), 0);
  assert.equal(evalGateThreshold("0.95"), 0.95);
  assert.equal(evalGateThreshold("1"), 1);
  for (const raw of ["-0.1", "1.1", "nonsense", "NaN", "Infinity"]) assert.equal(evalGateThreshold(raw), null);
});

test("fully covered suite meets inclusive threshold and fails below it", () => {
  const c = counts({ passed: 9, failed: 1, modelCalls: 10 });
  for (const strict of [false, true]) {
    const pass = assess("COMPLETE", c, 10, strict);
    assert.equal(pass.verdict, "PASS");
    assert.equal(pass.evidence, "complete");
    assert.equal(pass.passRate, 0.9);
    assert.equal(pass.failed, false);
    assert.equal(assess("COMPLETE", c, 10, strict, 0.91).verdict, "FAIL");
  }
});

test("errors, skips, ceiling stops and missing task IDs cannot make a full pass", () => {
  const cases: [SuiteStatus, SuiteCounts, number][] = [
    ["COMPLETE", counts({ passed: 1, errored: 1, modelCalls: 2 }), 2],
    ["COMPLETE", counts({ passed: 1, skipped: 1, modelCalls: 1 }), 2],
    ["STOPPED_AT_CEILING", counts({ passed: 1, modelCalls: 1 }), 2],
    ["STOPPED_EARLY", counts({ passed: 1, errored: 1, modelCalls: 1 }), 2],
    ["COMPLETE", counts({ passed: 1, modelCalls: 1 }), 2],
  ];
  for (const [status, c, expected] of cases) {
    const relaxed = assess(status, c, expected);
    assert.equal(relaxed.passRate, 1, "scored arithmetic unchanged");
    assert.equal(relaxed.verdict, "PARTIAL");
    assert.equal(relaxed.failed, false);
    const strict = assess(status, c, expected, true);
    assert.equal(strict.evidence, "partial");
    assert.equal(strict.verdict, "FAIL");
    assert.equal(strict.failed, true);
  }
  const below = assess("STOPPED_AT_CEILING", counts({ failed: 1, modelCalls: 1 }), 2);
  assert.equal(below.failed, true, "default still rejects scored failure");
});

test("explicit skips and empty suite selection preserve default exit but fail strict coverage", () => {
  const skipped = assess("SKIPPED", counts({ skipped: 2 }), 2);
  assert.equal(skipped.verdict, "NO_EVIDENCE");
  assert.equal(skipped.passRate, null);
  assert.equal(skipped.failed, false);
  assert.equal(assess("SKIPPED", counts({ skipped: 2 }), 2, true).failed, true);
  assert.equal(summariseEvalGate([], false).exitCode, 0);
  assert.equal(summariseEvalGate([], true).exitCode, 1);
});

test("error-only or ceiling-stopped suite still fails default and strict modes without a fabricated zero rate", () => {
  for (const strict of [false, true]) {
    for (const status of ["COMPLETE", "STOPPED_AT_CEILING", "STOPPED_EARLY"] as const) {
      const result = assess(status, counts({ errored: 1, modelCalls: 1 }), 2, strict);
      assert.equal(result.failed, true);
      assert.equal(result.passRate, null);
      assert.equal(result.evidence, "none");
    }
  }
});

test("summary exposes complete, partial and no-evidence suite counts independently of exit status", () => {
  const complete = assess("COMPLETE", counts({ passed: 2, modelCalls: 2 }), 2);
  const partial = assess("COMPLETE", counts({ passed: 1, modelCalls: 1 }), 2);
  const skipped = assess("SKIPPED", counts({ skipped: 2 }), 2);
  assert.deepEqual(summariseEvalGate([complete, partial, skipped], false), { complete: 1, partial: 1, noEvidence: 1, failed: 0, exitCode: 0 });
  assert.deepEqual(summariseEvalGate([complete, assess("COMPLETE", counts({ passed: 1, modelCalls: 1 }), 2, true), assess("SKIPPED", counts({ skipped: 2 }), 2, true)], true), { complete: 1, partial: 1, noEvidence: 1, failed: 2, exitCode: 1 });
});

test("early halt retains the prior ceiling-stop gate semantics without inventing a scored pass", () => {
  for (const strict of [false, true]) for (const c of [counts({ errored: 1 }), counts({ skipped: 1 }), counts({ passed: 1, errored: 1, modelCalls: 1 }), counts({ failed: 1, modelCalls: 1 })]) {
    const early = assess("STOPPED_EARLY", c, 3, strict);
    assert.deepEqual(early, assess("STOPPED_AT_CEILING", c, 3, strict));
    assert.notEqual(early.verdict, "PASS");
    if (strict || early.scored === 0) assert.equal(early.failed, true);
  }
});
