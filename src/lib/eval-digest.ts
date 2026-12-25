/** Truthful quality signals from the worker's bounded, newest-first suite history sample. */
import { evalGateThreshold } from "./eval-gate-config.ts";

export const EVAL_DIGEST_HISTORY_LIMIT = 60;
type HistoryRow = { suiteId: string; status: string; passed: number; failed: number; skipped: number; errored: number };
type EvalRate = { passRate: number; scored: number };
export type EvalDigestDrift = EvalRate & { suite: string; previous: number | null };
export type EvalDigestGap = {
  suite: string;
  scored: number;
  passRate: number | null;
  previous: number | null;
  skipped: number;
  errored: number;
  stoppedAtCeiling: boolean;
};
export type EvalDigestEvidence = {
  drift: EvalDigestDrift[];
  gaps: EvalDigestGap[];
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
 * The original task count/threshold are not stored in suite history, so even a gap-free observed
 * run does not prove full regression coverage. Input is ordered newest-first by the database.
 */
export function collectEvalDigestEvidence(newestFirst: readonly HistoryRow[], suiteNames: ReadonlyMap<string, string>, thresholdRaw: string | undefined): EvalDigestEvidence {
  const sample = newestFirst.slice(0, EVAL_DIGEST_HISTORY_LIMIT);
  const gate = evalGateThreshold(thresholdRaw);
  const bySuite = new Map<string, { latest: HistoryRow; previous: number | null }>();
  for (const row of sample) {
    const entry = bySuite.get(row.suiteId);
    if (!entry) bySuite.set(row.suiteId, { latest: row, previous: null });
    else if (entry.previous === null) entry.previous = scoreRate(row);
  }
  const drift: EvalDigestDrift[] = [];
  const gaps: EvalDigestGap[] = [];
  for (const [suiteId, { latest, previous }] of bySuite) {
    const suite = suiteNames.get(suiteId) ?? suiteId.slice(0, 8);
    const scored = latest.passed + latest.failed;
    const passRate = scoreRate(latest);
    if (passRate === null || latest.status !== "COMPLETE" || latest.skipped > 0 || latest.errored > 0) {
      gaps.push({ suite, scored, passRate, previous, skipped: latest.skipped, errored: latest.errored, stoppedAtCeiling: latest.status === "STOPPED_AT_CEILING" });
    }
    // A drop can still be measured even when the configured threshold is invalid.
    if (passRate !== null && ((gate !== null && passRate < gate) || (previous !== null && passRate < previous))) {
      drift.push({ suite, scored, passRate, previous });
    }
  }
  const unrepresentedSuites = [...suiteNames.keys()].filter(id => !bySuite.has(id)).length;
  return { drift, gaps, gateInvalid: gate === null, sampledRuns: sample.length, unrepresentedSuites };
}
