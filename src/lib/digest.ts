/**
 * Spec 44 — the proactive digest's pure core. The worker queries stored facts and hands them here;
 * what comes back is the brief a person reads first thing. Nothing here calls a model: a digest
 * that needs a key to say "three watches are failing" would never ship, and the facts are stored
 * rows anyway. Sections are additive — later specs append their own without touching this shape.
 */

import { EVAL_DIGEST_HISTORY_LIMIT, type EvalDigestEvidence } from "./eval-digest.ts";
import type { RecordedSuiteGate } from "./suite-history.ts";

export type DigestFacts = {
  /** Open attention items, most severe first (as the caller ordered them). */
  attention: { title: string; severity: string; body: string }[];
  /** Exact actionable count at build time; no approval titles/details are sent to digest channels. */
  pendingApprovals: number;
  /** Watches the failure ladder paused, and goals switched off. */
  paused: { kind: "watch" | "goal" | "routine"; title: string; why: string }[];
  /** Jobs that dead-lettered since the last digest (FAILED terminal, not RETRYING). */
  deadLettered: { kind: string; lastError: string | null }[];
  /** Queue health at build time. */
  queue: { workerLive: boolean; pending: number };
  /** What the last digest already said, so an unchanged day is not re-announced. */
  sinceLabel: string | null;
  /** Spec 54 — bounded recent eval evidence, including unscored or known-incomplete latest runs. */
  evalEvidence: EvalDigestEvidence;
};

/** One digest section: a heading, the rows that earned it, and the honest empty line. */
export type DigestSection = { heading: string; lines: string[]; empty: string };

const recordedGateLabel = (gate: RecordedSuiteGate) => `recorded ${gate.requireComplete ? "strict" : "default"} CI gate (threshold ${gate.threshold}): ${gate.verdict}`;

export function digestSections(facts: DigestFacts): DigestSection[] {
  const urgent = facts.attention.filter(a => a.severity === "urgent");
  const attention = facts.attention.filter(a => a.severity !== "urgent");
  const sections: DigestSection[] = [];
  if (urgent.length) sections.push({ heading: "Needs you now", lines: urgent.map(a => `${a.title} — ${a.body.slice(0, 160)}`), empty: "" });
  if (attention.length) sections.push({ heading: "Attention", lines: attention.slice(0, 5).map(a => `${a.title} — ${a.body.slice(0, 160)}`), empty: "" });
  if (facts.pendingApprovals > 0) sections.push({ heading: "Approvals", lines: [`${facts.pendingApprovals} approval(s) still actionable when this digest was prepared.`], empty: "" });
  if (facts.paused.length) sections.push({ heading: "Paused by the ladder", lines: facts.paused.map(p => `${p.title} (${p.kind}) — ${p.why}`), empty: "" });
  if (facts.deadLettered.length) sections.push({ heading: "Dead-lettered jobs", lines: facts.deadLettered.slice(0, 5).map(j => `${j.kind} — ${j.lastError ?? "no error recorded"}`), empty: "" });
  const evals = facts.evalEvidence;
  if (evals.gaps.length || evals.storedGateFailures.length || evals.gateInvalid || evals.unrepresentedSuites || evals.drift.length) {
    const lines = evals.gaps.slice(0, 5).map(e => `${e.suite}: latest run ${e.passRate === null ? "unscored" : `incomplete (${Math.round(e.passRate * 100)}% of ${e.scored} scored)`} · ${e.skipped} skipped · ${e.errored} errored${e.coverage ? ` · ${e.coverage.scored}/${e.coverage.expected} intended scored · ${e.coverage.missing} missing · ${e.coverage.unstarted} unstarted` : " · original task total unknown"}${e.stopDetail ? ` · ${e.stopDetail}` : ""}${e.passRate === null && e.previous !== null ? ` · prior scored rate ${Math.round(e.previous * 100)}% (not current)` : ""}${e.recordedGate ? ` · ${recordedGateLabel(e.recordedGate)}` : ""} — review the run before relying on its evals.`);
    if (evals.gaps.length > 5) lines.push(`${evals.gaps.length - 5} additional coverage gap(s) in the sample.`);
    lines.push(...evals.storedGateFailures.slice(0, 5).map(e => `${e.suite}: ${recordedGateLabel(e.gate)} — review the failed CI run.`));
    if (evals.storedGateFailures.length > 5) lines.push(`${evals.storedGateFailures.length - 5} additional recorded gate failure(s) in the sample.`);
    if (evals.gateInvalid) lines.push("EVAL_GATE_MIN_PASS is invalid; threshold comparison omitted until corrected. Drops between fully scored runs on the same recorded benchmark may still be reported.");
    if (evals.unrepresentedSuites) lines.push(`${evals.unrepresentedSuites} configured suite(s) not represented in the recent history sample; no conclusion about them.`);
    lines.push(`Based on ${evals.sampledRuns} newest stored suite run(s), up to ${EVAL_DIGEST_HISTORY_LIMIT}. Legacy history may lack original task totals; scored rates alone do not prove full coverage. Drift uses the current threshold, not a stored gate verdict. Historical drops require matching recorded benchmark inputs and complete coverage; missing or different inputs are not comparable.`);
    sections.push({ heading: "Eval evidence", lines, empty: "" });
  }
  if (evals.drift.length) sections.push({
    heading: "Eval scores to review",
    lines: evals.drift.slice(0, 5).map(e => `${e.suite}: ${Math.round(e.passRate * 100)}% of ${e.scored} scored${e.previous !== null ? ` (was ${Math.round(e.previous * 100)}% of scored on the same benchmark)` : " (below the current threshold; no matched historical rate)"}${e.recordedGate ? ` · ${recordedGateLabel(e.recordedGate)}` : ""} — run the suite and read the failures before trusting this seat`),
    empty: "",
  });
  sections.push({
    heading: "Queue",
    lines: [facts.queue.workerLive ? `A worker is live; ${facts.queue.pending} job(s) waiting.` : `No live worker — ${facts.queue.pending} queued job(s) will wait, and the board says so.`],
    empty: "",
  });
  return sections;
}

const NL = String.fromCharCode(10);

/** The rendered digest. Nothing stored means the quiet day is stated, never skipped silently. */
export function renderDigest(workspaceName: string, facts: DigestFacts, now: Date): string {
  const sections = digestSections(facts);
  const when = facts.sinceLabel ? ` since ${facts.sinceLabel}` : "";
  // The queue section is always present; "quiet" means nothing else earned a line.
  const factsSections = sections.slice(0, -1);
  const queueLine = sections[sections.length - 1].lines[0];
  const body = factsSections.length
    ? [...factsSections.flatMap(s => [`${s.heading}:`, ...s.lines]), queueLine].join(NL)
    : ["Everything the ladder watches is quiet.", queueLine].join(NL);
  return [`Arova digest · ${workspaceName} · ${now.toISOString().slice(0, 10)}${when}`, body].join(NL);
}
