/** Shared, versioned-by-fields suite history evidence. Legacy rows keep NULLs, never guessed. */
import { assessEvalGate, type EvalGateAssessment } from "./eval-gate-config.ts";
import type { SuiteCounts, SuiteStatus } from "./suite.ts";

export type SuiteGateVerdict = EvalGateAssessment["verdict"];
export type SuiteHistoryFields = {
  benchmarkCaseId?: string | null;
  benchmarkContextId?: string | null;
  expectedTaskCount?: number | null;
  availableTaskCount?: number | null;
  gateThreshold?: number | null;
  gateRequireComplete?: boolean | null;
  gateVerdict?: string | null;
  trigger?: string;
};
export type SuiteHistoryReadable = SuiteHistoryFields & Pick<SuiteCounts, "passed" | "failed" | "skipped" | "errored"> & { status: string };

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 2147483647;
const isThreshold = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;

export type RecordedSuiteCoverage = {
  expected: number;
  available: number;
  scored: number;
  missing: number;
  unstarted: number;
  complete: boolean;
};

/** Null means the run's original task snapshot is unknown or inconsistent, even if rates exist. */
export function readSuiteCoverage(row: SuiteHistoryReadable): RecordedSuiteCoverage | null {
  const { expectedTaskCount: expected, availableTaskCount: available, passed, failed, skipped, errored } = row;
  if (!isCount(expected) || !isCount(available) || available > expected || ![passed, failed, skipped, errored].every(isCount)) return null;
  const scored = passed + failed;
  const attempted = scored + skipped + errored;
  if (attempted > available) return null;
  return {
    expected, available, scored, missing: expected - available, unstarted: available - attempted,
    complete: expected > 0 && available === expected && scored === expected && row.status === "COMPLETE" && skipped === 0 && errored === 0,
  };
}

export type BenchmarkComparison = "comparable" | "different" | "unknown" | "incomplete";
export const validBenchmarkId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
/** Matching case counts are insufficient; compare complete scored runs on the identical recorded inputs only. */
export function compareSuiteBenchmarks(a: SuiteHistoryReadable,b: SuiteHistoryReadable): BenchmarkComparison {
  if (validBenchmarkId(a.benchmarkCaseId) && validBenchmarkId(b.benchmarkCaseId) && a.benchmarkCaseId !== b.benchmarkCaseId) return "different";
  if (![a.benchmarkCaseId,b.benchmarkCaseId,a.benchmarkContextId,b.benchmarkContextId].every(validBenchmarkId)) return "unknown";
  if (a.benchmarkContextId !== b.benchmarkContextId) return "different";
  const x=readSuiteCoverage(a),y=readSuiteCoverage(b);
  return x?.complete && y?.complete && x.expected===y.expected ? "comparable" : "incomplete";
}

export type RecordedSuiteGate = { threshold: number; requireComplete: boolean; verdict: SuiteGateVerdict };

/** Historical gate evidence is the actual recorded CI policy, not today's environment. */
export function readSuiteGate(row: SuiteHistoryReadable, coverage = readSuiteCoverage(row)): RecordedSuiteGate | null {
  const { gateThreshold: threshold, gateRequireComplete: requireComplete, gateVerdict: verdict } = row;
  if (!coverage || row.trigger !== "ci" || !isThreshold(threshold) || typeof requireComplete !== "boolean") return null;
  if (verdict !== "PASS" && verdict !== "PARTIAL" && verdict !== "NO_EVIDENCE" && verdict !== "FAIL") return null;
  // Fail closed on inconsistent positive evidence without re-running a historical policy.
  const rate = coverage.scored ? row.passed / coverage.scored : null;
  if (verdict === "PASS" && (!coverage.complete || rate === null || rate < threshold)) return null;
  if (verdict === "PARTIAL" && (requireComplete || coverage.complete || rate === null || rate < threshold)) return null;
  if (verdict === "NO_EVIDENCE" && (requireComplete || coverage.scored !== 0 || row.status !== "SKIPPED")) return null;
  return { threshold, requireComplete, verdict };
}

type SuiteHistoryCore = {
  benchmarkCaseId?: string | null; benchmarkContextId?: string | null;
  workspaceId: string;
  suiteId: string;
  status: SuiteStatus;
  counts: SuiteCounts;
  expectedTaskCount: number;
  availableTaskCount: number;
  startedAt: Date;
  finishedAt: Date;
};
type HistoryInput = SuiteHistoryCore & (
  { trigger: "person" | "queue"; gateThreshold?: never; gateRequireComplete?: never }
  | { trigger: "ci"; gateThreshold: number; gateRequireComplete: boolean }
);

/** One insert shape for manual, queued and CI writers; only CI has an actual gate verdict. */
export function buildSuiteRunHistoryValues(input: HistoryInput) {
  const { workspaceId, suiteId, status, counts, trigger, expectedTaskCount, availableTaskCount, startedAt, finishedAt } = input;
  const coverage = readSuiteCoverage({ status, ...counts, expectedTaskCount, availableTaskCount });
  if (!coverage || !isCount(counts.modelCalls) || counts.modelCalls > availableTaskCount) throw new Error("Suite history coverage counts are inconsistent.");
  if (trigger === "ci" && (!isThreshold(input.gateThreshold) || typeof input.gateRequireComplete !== "boolean")) throw new Error("Suite history gate settings are invalid.");
  const benchmarkCaseId = validBenchmarkId(input.benchmarkCaseId) ? input.benchmarkCaseId : null;
  const benchmarkContextId = benchmarkCaseId && validBenchmarkId(input.benchmarkContextId) ? input.benchmarkContextId : null;
  const assessment = trigger === "ci" ? assessEvalGate({ status, counts, expectedTasks: expectedTaskCount, threshold: input.gateThreshold, requireComplete: input.gateRequireComplete }) : null;
  return {
    workspaceId, suiteId, status, ...counts, trigger, startedAt, finishedAt, expectedTaskCount, availableTaskCount, benchmarkCaseId, benchmarkContextId,
    gateThreshold: trigger === "ci" ? input.gateThreshold : null,
    gateRequireComplete: trigger === "ci" ? input.gateRequireComplete : null,
    gateVerdict: assessment?.verdict ?? null,
  };
}
