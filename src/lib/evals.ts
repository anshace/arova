import { readSuiteCoverage, readSuiteGate, type SuiteHistoryReadable } from "./suite-history.ts";
import { suiteStopEvidence } from "./suite.ts";

/**
 * A deliberately small eval: one prompt, one answer, one expected fragment.
 *
 * The scorer is a substring check, not a model judge. A judge would add a second model call, a
 * second bill, and a second opinion that cannot be replayed; this reports exactly what it measured.
 */

export type EvalVerdict = { passed: boolean; detail: string };

const normalise = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

export function scoreEval(answer: string, expected: string): EvalVerdict {
  const wanted = normalise(expected);
  if (!wanted) return { passed: false, detail: "No expected answer was recorded, so nothing could be scored." };
  const got = normalise(answer);
  if (!got) return { passed: false, detail: "The model returned no text, so nothing could be scored." };
  const passed = got.includes(wanted);
  return {
    passed,
    detail: passed ? `The answer contains “${expected}”.` : `The answer does not contain “${expected}”.`,
  };
}

export type EvalTotals = {
  attempts: number;
  passed: number;
  failed: number;
  skipped: number;
  errored: number;
  medianMs: number | null;
};

export type EvalSummary = EvalTotals & {
  scored: number;
  unclassified: number;
  passRate: number | null;
};

/** The board supplies SQL aggregates across the entire workspace, never the recent-results page. */
export function summariseEvalTotals(totals?: EvalTotals): EvalSummary {
  const attempts = Number(totals?.attempts ?? 0);
  const passed = Number(totals?.passed ?? 0);
  const failed = Number(totals?.failed ?? 0);
  const skipped = Number(totals?.skipped ?? 0);
  const errored = Number(totals?.errored ?? 0);
  const scored = passed + failed;
  return {
    attempts, passed, failed, skipped, errored, scored,
    unclassified: Math.max(0, attempts - scored - skipped - errored),
    passRate: scored ? passed / scored : null,
    medianMs: totals?.medianMs == null ? null : Math.round(Number(totals.medianMs)),
  };
}

/** Skipped/error attempts are excluded from the rate and duration, not from the attempt count. */
export function summariseEvalResults(results: { status: string; durationMs: number }[]): EvalSummary {
  const scored = results.filter(r => r.status === "PASS" || r.status === "FAIL");
  const passed = scored.filter(r => r.status === "PASS").length;
  const times = scored.map(r => r.durationMs).sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  return summariseEvalTotals({
    attempts: results.length,
    passed,
    failed: scored.length - passed,
    skipped: results.filter(r => r.status === "SKIPPED").length,
    errored: results.filter(r => r.status === "ERROR").length,
    medianMs: times.length ? (times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2) : null,
  });
}

/** Legacy rows keep an unknown original denominator. New rows expose actual recorded coverage. */
export function describeHistoricalEvalRun(run: SuiteHistoryReadable) {
  const scored = run.passed + run.failed;
  const passRate = scored ? run.passed / scored : null;
  const coverage = readSuiteCoverage(run);
  const gate = readSuiteGate(run, coverage);
  const knownIncomplete = coverage ? !coverage.complete : run.status !== "COMPLETE" || run.skipped > 0 || run.errored > 0;
  const evidence = !scored ? "unscored" : coverage?.complete ? "complete" : knownIncomplete ? "incomplete" : "scored-only";
  const stop = suiteStopEvidence(run.status);
  const scoreLabel = !scored ? "unscored" : `${run.passed}/${scored} passed${knownIncomplete ? " · incomplete" : ""}`;
  const baseLabel = stop ? `${scoreLabel} · ${stop.label}` : scoreLabel;
  const label = gate ? `${baseLabel} · gate ${gate.verdict}` : coverage?.complete ? `${baseLabel} · all scored` : baseLabel;
  const coverageDetail = coverage
    ? `${scored}/${coverage.expected} intended tasks scored · ${run.skipped} skipped · ${run.errored} errored · ${coverage.missing} missing · ${coverage.unstarted} unstarted · ${coverage.complete ? "full scored coverage" : "incomplete coverage"} · ${gate ? `${gate.requireComplete ? "strict" : "default"} CI gate ≥ ${Math.round(gate.threshold * 100)}%: ${gate.verdict} (threshold ${gate.threshold})` : "no stored CI gate verdict"}`
    : `${scored} scored · ${run.skipped} skipped · ${run.errored} errored · ${knownIncomplete ? "known incomplete" : "recorded attempts only"} · original task count and gate threshold not recorded`;
  const tone = gate?.verdict === "PASS" ? "ran" : gate?.verdict === "FAIL" ? "fault" : knownIncomplete ? "waiting" : "idle";
  const detail = stop ? `${coverageDetail} · ${stop.detail}` : coverageDetail;
  return { scored, passRate, evidence, label, detail, tone, coverage, gate };
}
