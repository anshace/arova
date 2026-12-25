/**
 * Spec 45 — the regression gate (`npm run evals`). Records the same suite history as the board.
 * Default mode preserves the explicitly skipped/no-key exit behavior; --require-complete makes
 * missing, partial or unscored evidence fail CI rather than treating it as a verified suite.
 */
import { config as loadEnv } from "dotenv";
import { assessEvalGate, evalGateThreshold, parseEvalGateArgs, summariseEvalGate, type EvalGateAssessment, type EvalGateOptions } from "../src/lib/eval-gate-config.ts";
import type { SuiteCounts, SuiteStatus } from "../src/lib/suite.ts";
import { buildSuiteRunHistoryValues } from "../src/lib/suite-history.ts";

const HELP = "Usage: npm run evals -- [--suite <name>] [--require-complete] [--help]\n"
  + "Runs stored eval suites against their configured model, records history, and reports scored pass rate and coverage.\n"
  + "Default: explicit skipped suites may exit 0; incomplete coverage is not a full pass.\n"
  + "--require-complete  Exit 1 unless every selected task is scored and each suite meets the gate.\n"
  + "EVAL_GATE_MIN_PASS: fraction from 0 to 1 (default 0.9). Exit 2 for invalid options/settings or unmatched suite.\n";

async function runGate(options: EvalGateOptions, threshold: number): Promise<number> {
  // Deliberately defer all DB/runner imports until after help and option validation.
  const { and, eq } = await import("drizzle-orm");
  const { db } = await import("@/db");
  const { agents, evalTasks, evalSuites, suiteRuns } = await import("@/db/schema");
  const { runSuiteTasks } = await import("@/lib/suite");
  const { executeEvalTask } = await import("@/lib/eval-runner");
  const { systemPromptFor } = await import("@/lib/board-core");
  const { resolveForAgent, loadProfiles } = await import("@/lib/model-gateway");

  const wanted = options.suiteName;
  const suites = await db.select().from(evalSuites).where(wanted ? eq(evalSuites.name, wanted) : undefined);
  if (wanted && !suites.length) {
    console.error("eval-gate: no matching suite.");
    return 2;
  }
  if (!suites.length) {
    console.log("eval-gate: NO_EVIDENCE — no suites exist yet; nothing was verified.");
    return summariseEvalGate([], options.requireComplete).exitCode;
  }
  const assessments: EvalGateAssessment[] = [];
  for (const suite of suites) {
    const [agent] = await db.select().from(agents).where(eq(agents.id, suite.agentId)).limit(1);
    const tasks = (await db.select().from(evalTasks).where(and(eq(evalTasks.workspaceId, suite.workspaceId), eq(evalTasks.agentId, suite.agentId))))
      .filter(t => suite.taskIds.includes(t.id))
      .sort((a, b) => suite.taskIds.indexOf(a.id) - suite.taskIds.indexOf(b.id));
    const expectedTaskCount = suite.taskIds.length, availableTaskCount = tasks.length;
    const startedAt = new Date();
    let counts: SuiteCounts = { passed: 0, failed: 0, skipped: 0, errored: 0, modelCalls: 0 };
    let status: SuiteStatus = "COMPLETE";
    const profile = agent ? resolveForAgent(agent.provider, loadProfiles()) : null;
    if (!agent || !profile || !tasks.length || profile.name === "local" || !profile.configured) {
      status = "SKIPPED";
      counts = { ...counts, skipped: tasks.length };
      const reason = !agent ? "agent gone" : !tasks.length ? "no surviving tasks" : profile?.name === "local" ? "local model" : "no model key";
      console.log(`eval-gate: "${suite.name}" SKIPPED (${reason}) — no model was called.`);
    } else {
      const system = await systemPromptFor(suite.workspaceId, agent, []);
      const outcome = await runSuiteTasks(tasks, suite.callCeiling, task => executeEvalTask({ workspaceId: suite.workspaceId, task, agent, profile, system }).then(a => a.outcome));
      counts = outcome.counts;
      status = outcome.status;
    }
    const result = assessEvalGate({ status, counts, expectedTasks: expectedTaskCount, threshold, requireComplete: options.requireComplete });
    await db.insert(suiteRuns).values(buildSuiteRunHistoryValues({ workspaceId: suite.workspaceId, suiteId: suite.id, status, counts, expectedTaskCount, availableTaskCount, trigger: "ci", gateThreshold: threshold, gateRequireComplete: options.requireComplete, startedAt, finishedAt: new Date() }));
    assessments.push(result);
    const rate = result.passRate === null ? "unscored" : `${Math.round(result.passRate * 100)}%`;
    const missing = expectedTaskCount - availableTaskCount;
    const unstarted = Math.max(0, availableTaskCount - result.scored - counts.skipped - counts.errored);
    const gate = result.thresholdMet === null ? "not measured" : result.thresholdMet ? "met" : "below threshold";
    console.log(`eval-gate: "${suite.name}" ${status} · ${counts.passed}/${result.scored} passed (${rate}) · coverage ${result.scored}/${result.expectedTasks} scored · ${counts.skipped} skipped · ${counts.errored} errored · ${missing} missing · ${unstarted} unstarted · ${counts.modelCalls} call(s) · gate ≥ ${Math.round(threshold * 100)}% ${gate} · evidence ${result.evidence} → ${result.verdict}`);
  }
  const summary = summariseEvalGate(assessments, options.requireComplete);
  const message = `eval-gate: ${summary.complete} complete, ${summary.partial} partial, ${summary.noEvidence} without scored evidence, ${summary.failed} failed gate policy.`;
  if (summary.exitCode) console.error(message);
  else console.log(message);
  if (summary.partial || summary.noEvidence) console.log("eval-gate: incomplete coverage is not proof of full regression readiness.");
  return summary.exitCode;
}

async function main(): Promise<number> {
  const parsed = parseEvalGateArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`eval-gate: ${parsed.error}`);
    return 2;
  }
  if (parsed.options.help) {
    console.log(HELP);
    return 0;
  }
  loadEnv({ path: ".env.local", quiet: true });
  loadEnv({ path: ".env", quiet: true });
  const threshold = evalGateThreshold(process.env.EVAL_GATE_MIN_PASS);
  if (threshold === null) {
    console.error("eval-gate: EVAL_GATE_MIN_PASS must be a finite fraction from 0 to 1.");
    return 2;
  }
  return runGate(parsed.options, threshold);
}

process.exitCode = await main();
