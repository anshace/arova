import { withRunAttempt, type RunQueueClaim } from "./queue-run-ownership.ts";
import { db } from "@/db";
import { agents, evalTasks, runs } from "@/db/schema";
import { num, overQuota, recordUsage } from "@/lib/budget";
import { EvalEvidencePersistenceError, persistEvalEvidence, type EvalEvidenceStatus } from "@/lib/eval-evidence";
import { ensureAgentVersion } from "@/lib/versions-drizzle";
import { estimateTokens, receiveUnaryCompletion, requestCompletion, type ProviderProfile } from "@/lib/model-gateway";
import { scoreEval } from "@/lib/evals";
import { normaliseCapabilities, tokenBudgetFor } from "@/lib/tools";
import type { TaskOutcome } from "@/lib/suite";

type TaskRow = typeof evalTasks.$inferSelect;
type AgentRow = typeof agents.$inferSelect;

export type EvalAttempt = {
  id: string;
  status: string;
  score: number;
  detail: string;
  durationMs: number;
  outcome: TaskOutcome;
};

const requestTimeoutMs = () => num(process.env.MODEL_TIMEOUT_MS, 45000);
type AttemptEvidence = { status: EvalEvidenceStatus; summary: string; detail: string; called: boolean; halt?: boolean };

/**
 * One measured attempt, shared by the single Eval button and a suite. The run is pinned to the
 * seat's current instructions. Provider execution is outside the terminal evidence transaction;
 * a cancelled/otherwise finished run gets no new verdict, and a persistence error propagates.
 */
export async function executeEvalTask(input: { workspaceId: string; task: TaskRow; agent: AgentRow; profile: ProviderProfile; system: string; pinnedVersionId?: string; queueClaim?: RunQueueClaim }): Promise<EvalAttempt> {
  const { workspaceId, task, agent, profile, system } = input;
  const startedAt = new Date();
  let runId: string;
  try {
    const agentVersionId = input.pinnedVersionId ?? await ensureAgentVersion(agent);
    const [evalRun] = await withRunAttempt(db, workspaceId, input.queueClaim, tx => tx.insert(runs).values({
      workspaceId, agentId: agent.id, agentVersionId,
      title: `Eval · ${task.name}`, status: "RUNNING", summary: task.prompt.slice(0, 240), initiator: "person", startedAt,
    }).returning({ id: runs.id }));
    if (!evalRun?.id) throw new Error("Eval run insert was not acknowledged.");
    runId = evalRun.id;
  } catch {
    throw new EvalEvidencePersistenceError("start");
  }

  const settle = async (attempt: AttemptEvidence): Promise<EvalAttempt> => {
    const completedAt = new Date();
    const durationMs = Math.min(2_147_483_647, Math.max(0, completedAt.getTime() - startedAt.getTime()));
    const evidence = await persistEvalEvidence(db, {
      workspaceId, agentId: agent.id, taskId: task.id, runId, taskName: task.name,
      status: attempt.status, summary: attempt.summary, detail: attempt.detail, durationMs, completedAt,
    });
    if (evidence.kind === "not-running") return {
      id: "", status: "SKIPPED", score: 0, detail: "The run was no longer running before a verdict was recorded. No new verdict was added.", durationMs,
      outcome: { status: "SKIPPED", called: attempt.called, halt: true },
    };
    return { ...evidence.row, outcome: { status: attempt.status, called: attempt.called, ...(attempt.halt ? { halt: true } : {}) } };
  };

  if (profile.name === "local" || !profile.configured) {
    const detail = `${profile.label} is not configured on this server, so nothing was called.`;
    return settle({ status: "SKIPPED", summary: detail, detail, called: false, halt: true });
  }
  let budgetSpent: boolean;
  try {
    budgetSpent = await overQuota(workspaceId, profile);
  } catch {
    const detail = "The model budget could not be checked; no model call was attempted.";
    return settle({ status: "ERROR", summary: detail, detail, called: false, halt: true });
  }
  if (budgetSpent) {
    const detail = "The daily model budget is spent; nothing was called.";
    return settle({ status: "SKIPPED", summary: detail, detail, called: false, halt: true });
  }

  let attemptedRequest = false, called = false, usageRecorded = false;
  let received: Awaited<ReturnType<typeof receiveUnaryCompletion>>;
  try {
    const caps = normaliseCapabilities(agent.capabilities);
    const maxTokens = tokenBudgetFor(caps);
    received = await receiveUnaryCompletion({
      request: async () => {
        attemptedRequest = true;
        const response = await requestCompletion({
          profile,
          messages: [{ role: "system", content: system }, { role: "user", content: task.prompt }],
          maxTokens, stream: false, timeoutMs: requestTimeoutMs(),
        });
        called = true; // Confirmed successful completion response, not a billing claim.
        return response;
      },
      inputTokens: estimateTokens(task.prompt),
      // Record usage once for the observed response, even if a later cancel wins or the body
      // is unreadable. A rejected request is not a confirmed completion.
      recordUsage: async (inputTokens, outputTokens, exact) => {
        await recordUsage(workspaceId, profile.name, inputTokens, outputTokens, exact);
        usageRecorded = true;
      },
    });
  } catch {
    const detail = !attemptedRequest
      ? "The model request could not be prepared. No model call was attempted."
      : !called
        ? "No successful model response was confirmed. A request may have been attempted; usage is unconfirmed. The suite stopped."
        : "The model responded, but usage evidence could not be confirmed. The answer was not scored; the suite stopped.";
    return settle({ status: "ERROR", summary: detail, detail, called, halt: true });
  }
  if (!called || !usageRecorded) {
    const detail = called
      ? "The model responded, but usage evidence could not be confirmed. The answer was not scored; the suite stopped."
      : "No successful model response was confirmed. A request may have been attempted; usage is unconfirmed. The suite stopped.";
    return settle({ status: "ERROR", summary: detail, detail, called, halt: true });
  }
  if (received.status === "failed") {
    const detail = "The model returned no scorable reply. Reported or estimated usage was recorded.";
    return settle({ status: "ERROR", summary: detail, detail, called: true });
  }
  const answer = received.text;

  let verdict: ReturnType<typeof scoreEval>;
  try {
    verdict = scoreEval(answer, task.expected);
  } catch {
    const detail = "The model response could not be scored. Usage was recorded; the suite stopped.";
    return settle({ status: "ERROR", summary: detail, detail, called: true, halt: true });
  }
  return settle({ status: verdict.passed ? "PASS" : "FAIL", summary: verdict.detail, detail: `${verdict.detail} Answer: ${answer.slice(0, 600)}`, called: true });
}
