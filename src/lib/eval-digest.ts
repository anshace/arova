/** Truthful quality signals from the worker's bounded, newest-first suite history sample. */
import { evalGateThreshold } from "./eval-gate-config.ts";
import { suiteStopEvidence } from "./suite.ts";
import { compareSuiteBenchmarks, readSuiteCoverage, readSuiteGate, type RecordedSuiteCoverage, type RecordedSuiteGate, type SuiteHistoryReadable } from "./suite-history.ts";

export const EVAL_DIGEST_HISTORY_LIMIT = 60;
type HistoryRow = SuiteHistoryReadable & { suiteId: string };
type EvalRate = { passRate: number; scored: number };
export type EvalDigestDrift = EvalRate & { suite: string; previous: number | null; recordedGate?: RecordedSuiteGate };
export type EvalDigestGap = {
  suite: string;
  scored: number;
  passRate: number | null;
  previous: number | null;
  skipped: number;
  errored: number;
  stopDetail: string | null;
  coverage?: RecordedSuiteCoverage;
  recordedGate?: RecordedSuiteGate;
};
export type EvalDigestEvidence = {
  drift: EvalDigestDrift[];
  gaps: EvalDigestGap[];
  storedGateFailures: { suite: string; gate: RecordedSuiteGate }[];
  gateInvalid: boolean;
  sampledRuns: number;
  unrepresentedSuites: number;
};

const scoreRate = (row: HistoryRow) => {
  const scored = row.passed + row.failed;
  return scored ? row.passed / scored : null;
};

/**
 * Never silently skip the most recent observed run. Its scored rate, if any, is distinct from
 * coverage; older scored rows can provide context but not substitute for missing current evidence.
 * Legacy suite rows have no original task count; new rows can identify even a missing task under
 * a COMPLETE status. Input is ordered newest-first by the database.
 */
export function collectEvalDigestEvidence(newestFirst: readonly HistoryRow[], suiteNames: ReadonlyMap<string, string>, thresholdRaw: string | undefined): EvalDigestEvidence {
  const sample = newestFirst.slice(0, EVAL_DIGEST_HISTORY_LIMIT);
  const gate = evalGateThreshold(thresholdRaw);
  const bySuite = new Map<string, { latest: HistoryRow; prior: HistoryRow | null }>();
  for (const row of sample) {
    const entry = bySuite.get(row.suiteId);
    if (!entry) bySuite.set(row.suiteId, { latest: row, prior: null });
    else if (!entry.prior && scoreRate(row) !== null) entry.prior = row;
  }
  const drift: EvalDigestDrift[] = [];
  const gaps: EvalDigestGap[] = [];
  const storedGateFailures: { suite: string; gate: RecordedSuiteGate }[] = [];
  for (const [suiteId, { latest, prior }] of bySuite) {
    const previous = prior ? scoreRate(prior) : null;
    const matched = !!prior && compareSuiteBenchmarks(latest, prior) === "comparable";
    const suite = suiteNames.get(suiteId) ?? suiteId.slice(0, 8);
    const scored = latest.passed + latest.failed;
    const passRate = scoreRate(latest);
    const coverage = readSuiteCoverage(latest);
    const recordedGate = readSuiteGate(latest, coverage);
    const hasGap = passRate === null || (coverage ? !coverage.complete : latest.status !== "COMPLETE" || latest.skipped > 0 || latest.errored > 0);
    // A drop can still be measured even when the current configured threshold is invalid.
    const drifted = passRate !== null && ((gate !== null && passRate < gate) || (matched && previous !== null && passRate < previous));
    if (hasGap) {
      gaps.push({ suite, scored, passRate, previous, skipped: latest.skipped, errored: latest.errored, stopDetail: suiteStopEvidence(latest.status)?.detail ?? null, ...(coverage ? { coverage } : {}), ...(recordedGate ? { recordedGate } : {}) });
    }
    if (drifted && passRate !== null) {
      drift.push({ suite, scored, passRate, previous:matched ? previous : null, ...(!hasGap && recordedGate ? { recordedGate } : {}) });
    }
    // Do not hide an actual failed CI gate just because the current threshold is now lower.
    if (!hasGap && !drifted && recordedGate?.verdict === "FAIL") storedGateFailures.push({ suite, gate: recordedGate });
  }
  const unrepresentedSuites = [...suiteNames.keys()].filter(id => !bySuite.has(id)).length;
  return { drift, gaps, storedGateFailures, gateInvalid: gate === null, sampledRuns: sample.length, unrepresentedSuites };
}
