/**
 * Spec 45 — the regression gate (`npm run evals`). Records the same suite history as the board.
 * Default mode preserves the explicitly skipped/no-key exit behavior; --require-complete makes
 * missing, partial or unscored evidence fail CI. --json emits a versioned evidence report only.
 */
import { config as loadEnv } from "dotenv";
import { assessEvalGate, evalGateThreshold, parseEvalGateArgs, type EvalGateOptions } from "../src/lib/eval-gate-config.ts";
import { evalGateReport, evalGateSuiteReport, type EvalGateOutcome, type EvalGateReport, type EvalGateSkipReason, type EvalGateSuiteReport } from "../src/lib/eval-gate-report.ts";
import type { SuiteCounts, SuiteStatus } from "../src/lib/suite.ts";
import { buildSuiteRunHistoryValues } from "../src/lib/suite-history.ts";

const HELP = "Usage: npm run evals -- [--suite <name>] [--require-complete] [--json] [--help]\n"
  + "Runs stored eval suites against their configured model, records history, and reports scored pass rate and coverage.\n"
  + "Default: explicit skipped suites may exit 0; incomplete coverage is not a full pass.\n"
  + "--require-complete  Exit 1 unless every selected task is scored and each suite meets the gate.\n"
  + "--json  Emit one versioned evidence report on stdout (use npm run --silent evals). No prompt, answer, provider detail or credential.\n"
  + "EVAL_GATE_MIN_PASS: fraction from 0 to 1 (default 0.9). Exit 2 for invalid options/settings or unmatched suite.\n";

const skipLabels: Record<EvalGateSkipReason, string> = {
  "agent-gone": "agent gone",
  "no-surviving-tasks": "no surviving tasks",
  "local-model": "local model",
  "unconfigured-model": "no model key",
};

async function runGate(options: EvalGateOptions, threshold: number): Promise<EvalGateReport> {
  const policy = { minimumPassRate: threshold, requireComplete: options.requireComplete };
  let selectedSuites: number | null = null;
  const recorded: EvalGateSuiteReport[] = [];
  const finish = (outcome: EvalGateOutcome) => evalGateReport({ outcome, policy, selectedSuites, suites: recorded });
  try {
    // Deliberately defer all DB/runner imports until after help and option validation.
    const { and, eq } = await import("drizzle-orm");
    const { db } = await import("@/db");
    const { agents, evalTasks, evalSuites, suiteRuns } = await import("@/db/schema");
    const { runSuiteTasks } = await import("@/lib/suite");
    const { benchmarkCaseId: caseIdentity } = await import("@/lib/eval-benchmark");
    const { captureSuiteContext } = await import("@/lib/suite-context");
    const { executeEvalTask } = await import("@/lib/eval-runner");
    const { systemPromptFor } = await import("@/lib/board-core");
    const { resolveForAgent, loadProfiles } = await import("@/lib/model-gateway");

    const wanted = options.suiteName;
    const suites = await db.select().from(evalSuites).where(wanted ? eq(evalSuites.name, wanted) : undefined);
    selectedSuites = suites.length;
    if (wanted && !suites.length) {
      console.error("eval-gate: no matching suite.");
      return finish("unmatched-suite");
    }
    if (!suites.length) {
      if (!options.json) console.log("eval-gate: NO_EVIDENCE — no suites exist yet; nothing was verified.");
      return finish("no-suites");
    }
    for (const suite of suites) {
      const [agent] = await db.select().from(agents).where(and(eq(agents.id, suite.agentId), eq(agents.workspaceId, suite.workspaceId))).limit(1);
      const tasks = (await db.select().from(evalTasks).where(and(eq(evalTasks.workspaceId, suite.workspaceId), eq(evalTasks.agentId, suite.agentId))))
        .filter(t => suite.taskIds.includes(t.id))
        .sort((a, b) => suite.taskIds.indexOf(a.id) - suite.taskIds.indexOf(b.id));
      const expectedTaskCount = suite.taskIds.length, availableTaskCount = tasks.length;
      const benchmarkCaseId = caseIdentity({workspaceId:suite.workspaceId,suiteId:suite.id,taskIds:suite.taskIds,callCeiling:suite.callCeiling,tasks});
      let benchmarkContextId: string | null = null;
      const startedAt = new Date();
      let counts: SuiteCounts = { passed: 0, failed: 0, skipped: 0, errored: 0, modelCalls: 0 };
      let status: SuiteStatus = "COMPLETE";
      let skipReason: EvalGateSkipReason | null = null;
      const profile = agent ? resolveForAgent(agent.provider, loadProfiles()) : null;
      if (!agent || !profile || !tasks.length || profile.name === "local" || !profile.configured) {
        status = "SKIPPED";
        counts = { ...counts, skipped: tasks.length };
        skipReason = !agent ? "agent-gone" : !tasks.length ? "no-surviving-tasks" : profile?.name === "local" ? "local-model" : "unconfigured-model";
        if (!options.json) console.log(`eval-gate: "${suite.name}" SKIPPED (${skipLabels[skipReason]}) — no model was called.`);
      } else {
        const system = await systemPromptFor(suite.workspaceId, agent, []);
        const context = await captureSuiteContext(agent, profile, system);
        benchmarkContextId = context.benchmarkContextId;
        const outcome = await runSuiteTasks(tasks, suite.callCeiling, task => executeEvalTask({ workspaceId: suite.workspaceId, task, agent, profile, system, pinnedVersionId:context.agentVersionId }).then(a => a.outcome));
        counts = outcome.counts;
        status = outcome.status;
      }
      const result = assessEvalGate({ status, counts, expectedTasks: expectedTaskCount, threshold, requireComplete: options.requireComplete });
      const finishedAt = new Date();
      const [history] = await db.insert(suiteRuns).values(buildSuiteRunHistoryValues({ workspaceId: suite.workspaceId, suiteId: suite.id, status, counts, expectedTaskCount, availableTaskCount, trigger: "ci", benchmarkCaseId, benchmarkContextId, gateThreshold: threshold, gateRequireComplete: options.requireComplete, startedAt, finishedAt })).returning({ id: suiteRuns.id });
      if (!history?.id) throw new Error("Suite history insert was not acknowledged.");
      // Only acknowledge report rows after their durable history insert returns an ID.
      const row = evalGateSuiteReport({ suiteId: suite.id, suiteName: suite.name, historyId: history.id, status, counts, availableTasks: availableTaskCount, benchmarkCaseId, benchmarkContextId:benchmarkCaseId ? benchmarkContextId : null, assessment: result, skipReason, startedAt, finishedAt });
      recorded.push(row);
      if (!options.json) {
        const rate = row.passRate === null ? "unscored" : `${Math.round(row.passRate * 100)}%`;
        const gate = row.thresholdMet === null ? "not measured" : row.thresholdMet ? "met" : "below threshold";
        console.log(`eval-gate: "${suite.name}" ${status} · ${counts.passed}/${row.scored} passed (${rate}) · coverage ${row.scored}/${row.expectedTasks} scored · ${counts.skipped} skipped · ${counts.errored} errored · ${row.missingTasks} missing · ${row.unstartedTasks} unstarted · ${counts.modelCalls} call(s) · gate ≥ ${Math.round(threshold * 100)}% ${gate} · benchmark inputs ${row.benchmarkCaseId && row.benchmarkContextId ? "recorded" : "not fully identified"} · evidence ${row.evidence} → ${row.verdict}`);
      }
    }
    const report = finish("completed");
    if (!options.json) {
      const { complete, partial, noEvidence, failed } = report.summary;
      const message = `eval-gate: ${complete} complete, ${partial} partial, ${noEvidence} without scored evidence, ${failed} failed gate policy.`;
      if (report.exitCode) console.error(message);
      else console.log(message);
      if (partial || noEvidence) console.log("eval-gate: incomplete coverage is not proof of full regression readiness.");
    }
    return report;
  } catch {
    // Driver/provider exceptions may contain private connection information or prompt fragments.
    // Do not echo them; previously acknowledged rows remain truthful partial evidence.
    console.error("eval-gate: execution did not complete. Some suite history may have been recorded; check the test installation.");
    return finish("runtime-error");
  }
}

function emitReport(report: EvalGateReport, json: boolean): number {
  if (json) console.log(JSON.stringify(report));
  return report.exitCode;
}

const usageReport = (outcome: EvalGateOutcome) => evalGateReport({ outcome, policy: null, selectedSuites: null, suites: [] });

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const parsed = parseEvalGateArgs(args);
  if (!parsed.ok) {
    console.error(`eval-gate: ${parsed.error}`);
    return emitReport(usageReport("invalid-options"), args.includes("--json"));
  }
  if (parsed.options.help) {
    console.log(HELP);
    return 0;
  }
  try {
    loadEnv({ path: ".env.local", quiet: true });
    loadEnv({ path: ".env", quiet: true });
    const threshold = evalGateThreshold(process.env.EVAL_GATE_MIN_PASS);
    if (threshold === null) {
      console.error("eval-gate: EVAL_GATE_MIN_PASS must be a finite fraction from 0 to 1.");
      return emitReport(usageReport("invalid-configuration"), parsed.options.json);
    }
    return emitReport(await runGate(parsed.options, threshold), parsed.options.json);
  } catch {
    console.error("eval-gate: could not inspect local settings or complete the report.");
    return emitReport(usageReport("runtime-error"), parsed.options.json);
  }
}

process.exitCode = await main();
