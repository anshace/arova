/** Versioned, data-minimised evidence for CI. Export only explicitly selected history fields. */
import { summariseEvalGate, type EvalGateAssessment } from "./eval-gate-config.ts";
import type { SuiteCounts, SuiteStatus } from "./suite.ts";

import { validBenchmarkId } from "./suite-history.ts";

export type EvalGatePolicy = { minimumPassRate: number; requireComplete: boolean };
export type EvalGateOutcome = "completed" | "no-suites" | "unmatched-suite" | "invalid-options" | "invalid-configuration" | "runtime-error";
export type EvalGateSkipReason = "agent-gone" | "no-surviving-tasks" | "local-model" | "unconfigured-model";

/** IDs identify the acknowledged suite history row; names are user-defined workspace data. */
export type EvalGateSuiteReport = EvalGateAssessment & {
  benchmarkCaseId: string | null; benchmarkContextId: string | null;
  suiteId: string;
  suiteName: string;
  historyId: string;
  status: SuiteStatus;
  availableTasks: number;
  missingTasks: number;
  unstartedTasks: number;
  counts: SuiteCounts;
  skipReason: EvalGateSkipReason | null;
  startedAt: string;
  finishedAt: string;
};

export function evalGateSuiteReport(input: {
  benchmarkCaseId?: string | null; benchmarkContextId?: string | null;
  suiteId: string; suiteName: string; historyId: string; status: SuiteStatus;
  counts: SuiteCounts; availableTasks: number; assessment: EvalGateAssessment;
  skipReason: EvalGateSkipReason | null; startedAt: Date; finishedAt: Date;
}): EvalGateSuiteReport {
  const { suiteId, suiteName, historyId, status, counts, availableTasks, assessment, skipReason, startedAt, finishedAt } = input;
  const { passed, failed, skipped, errored, modelCalls } = counts;
  const { evidence, passRate, scored, expectedTasks, thresholdMet, verdict } = assessment;
  return {
    suiteId, suiteName, historyId, status,
    benchmarkCaseId:validBenchmarkId(input.benchmarkCaseId) ? input.benchmarkCaseId : null,
    benchmarkContextId:validBenchmarkId(input.benchmarkCaseId) && validBenchmarkId(input.benchmarkContextId) ? input.benchmarkContextId : null,
    expectedTasks, availableTasks, missingTasks: expectedTasks - availableTasks,
    unstartedTasks: Math.max(0, availableTasks - scored - skipped - errored),
    counts: { passed, failed, skipped, errored, modelCalls },
    evidence, passRate, scored, thresholdMet, failed: assessment.failed, verdict, skipReason,
    startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(),
  };
}

export type EvalGateReport = {
  kind: "arova-eval-gate-report";
  version: 1;
  scope: "stored-eval-fragment-checks";
  outcome: EvalGateOutcome;
  policy: EvalGatePolicy | null;
  selectedSuites: number | null;
  recordedSuites: number;
  allSuitesFullyScored: boolean;
  allSuitesPassed: boolean;
  summary: { complete: number; partial: number; noEvidence: number; failed: number };
  suites: EvalGateSuiteReport[];
  exitCode: 0 | 1 | 2;
};

/** A permissive exit 0 or an interrupted run is not evidence of a full regression pass. */
export function evalGateReport(input: { outcome: EvalGateOutcome; policy: EvalGatePolicy | null; selectedSuites: number | null; suites: readonly EvalGateSuiteReport[] }): EvalGateReport {
  const { policy, selectedSuites, suites } = input;
  const completeRun = input.outcome === "completed" && policy !== null && selectedSuites !== null && selectedSuites > 0 && suites.length === selectedSuites;
  const outcome = input.outcome === "completed" && !completeRun ? "runtime-error" : input.outcome;
  const { complete, partial, noEvidence, failed, exitCode: summaryExitCode } = summariseEvalGate(suites, policy?.requireComplete ?? false);
  const exitCode = outcome === "invalid-options" || outcome === "invalid-configuration" || outcome === "unmatched-suite" ? 2
    : outcome === "runtime-error" || summaryExitCode === 1 ? 1 : 0;
  const allSuitesFullyScored = completeRun && suites.every(suite => suite.evidence === "complete");
  const allSuitesPassed = allSuitesFullyScored && suites.every(suite => suite.verdict === "PASS");
  return {
    kind: "arova-eval-gate-report", version: 1, scope: "stored-eval-fragment-checks", outcome,
    policy: policy ? { minimumPassRate: policy.minimumPassRate, requireComplete: policy.requireComplete } : null,
    selectedSuites, recordedSuites: suites.length, allSuitesFullyScored, allSuitesPassed,
    summary: { complete, partial, noEvidence, failed }, suites: [...suites], exitCode,
  };
}
