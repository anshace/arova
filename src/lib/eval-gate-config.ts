/** Spec 45/54 — the pass-rate gate the CI script and the digest's drift section share. */
import type { SuiteCounts, SuiteStatus } from "./suite.ts";

export const EVAL_GATE_DEFAULT_PASS = 0.9;

export type EvalGateOptions = { suiteName?: string; requireComplete: boolean; json: boolean; help: boolean };
export type EvalGateArgs = { ok: true; options: EvalGateOptions } | { ok: false; error: string };

/** Refuse malformed selectors before touching the database or starting model calls. */
export function parseEvalGateArgs(args: readonly string[]): EvalGateArgs {
  const options: EvalGateOptions = { requireComplete: false, json: false, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--suite") {
      const value = args[++i];
      if (options.suiteName !== undefined || !value?.trim() || value.startsWith("--")) return { ok: false, error: "Supply one nonempty suite name after --suite." };
      options.suiteName = value;
    } else if (arg === "--require-complete") {
      if (options.requireComplete) return { ok: false, error: "Supply --require-complete only once." };
      options.requireComplete = true;
    } else if (arg === "--json") {
      if (options.json) return { ok: false, error: "Supply --json only once." };
      options.json = true;
    } else if (arg === "--help") {
      options.help = true;
    } else return { ok: false, error: "Unknown eval-gate option. Run npm run evals -- --help." };
  }
  return { ok: true, options };
}

/** A blank or absent setting uses the documented default; other values must be a fraction. */
export function evalGateThreshold(raw: string | undefined): number | null {
  if (!raw?.trim()) return EVAL_GATE_DEFAULT_PASS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}

export type EvalGateEvidence = "complete" | "partial" | "none";
export type EvalGateAssessment = {
  evidence: EvalGateEvidence;
  passRate: number | null;
  scored: number;
  expectedTasks: number;
  thresholdMet: boolean | null;
  failed: boolean;
  verdict: "PASS" | "PARTIAL" | "NO_EVIDENCE" | "FAIL";
};

/**
 * Scored pass rate remains PASS/(PASS+FAIL). Coverage is a separate condition: errors, skips,
 * absent/deleted tasks, or a ceiling must not be silently treated as a fully verified suite.
 * Default exit behavior retains spec 45's explicit skips; strict mode requires full evidence.
 */
export function assessEvalGate(input: { status: SuiteStatus; counts: SuiteCounts; expectedTasks: number; threshold: number; requireComplete: boolean }): EvalGateAssessment {
  const { status, counts, expectedTasks, threshold, requireComplete } = input;
  const scored = counts.passed + counts.failed;
  const passRate = scored > 0 ? counts.passed / scored : null;
  const thresholdMet = passRate === null ? null : passRate >= threshold;
  const evidence: EvalGateEvidence = scored === 0 ? "none"
    : status === "COMPLETE" && expectedTasks > 0 && scored === expectedTasks && counts.skipped === 0 && counts.errored === 0 ? "complete"
      : "partial";
  const failed = thresholdMet === false || (thresholdMet === null && status !== "SKIPPED") || (requireComplete && evidence !== "complete");
  const verdict = failed ? "FAIL" : evidence === "none" ? "NO_EVIDENCE" : evidence === "partial" ? "PARTIAL" : "PASS";
  return { evidence, passRate, scored, expectedTasks, thresholdMet, failed, verdict };
}

export function summariseEvalGate(assessments: readonly EvalGateAssessment[], requireComplete: boolean) {
  const complete = assessments.filter(a => a.evidence === "complete").length;
  const partial = assessments.filter(a => a.evidence === "partial").length;
  const noEvidence = assessments.filter(a => a.evidence === "none").length;
  const failed = assessments.filter(a => a.failed).length;
  return { complete, partial, noEvidence, failed, exitCode: failed || (requireComplete && assessments.length === 0) ? 1 : 0 };
}
