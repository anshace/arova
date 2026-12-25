/** Atomic, workspace-scoped run terminal evidence. No model or provider call belongs here. */
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { evalResults, events, runs } from "../db/schema.ts";

export type EvalEvidenceStatus = "PASS" | "FAIL" | "SKIPPED" | "ERROR";
export type EvalEvidenceDatabase = Pick<NodePgDatabase, "transaction">;
export type EvalEvidenceInput = {
  workspaceId: string;
  agentId: string;
  taskId: string;
  runId: string;
  taskName: string;
  status: EvalEvidenceStatus;
  summary: string;
  detail: string;
  durationMs: number;
  completedAt: Date;
};
export type RecordedEvalEvidence = { id: string; status: string; score: number; detail: string; durationMs: number };
export type EvalEvidenceResult = { kind: "recorded"; row: RecordedEvalEvidence } | { kind: "not-running" };

/** Fixed messages only: a DB error may contain private connection details. */
export class EvalEvidencePersistenceError extends Error {
  constructor(phase: "start" | "finish" = "finish") {
    super(phase === "start" ? "The eval run could not be started. No model call was attempted." : "Eval evidence could not be confirmed. No scored verdict is being returned.");
    this.name = "EvalEvidencePersistenceError";
  }
}

/**
 * The guarded UPDATE is the cancel/finish boundary. If a concurrent cancel already won, no
 * result or event is added. Otherwise the terminal run, scored/unscored verdict, and audit event
 * are one transaction. An insert/commit error is never reported as a cancel or a scored attempt.
 */
export async function persistEvalEvidence(database: EvalEvidenceDatabase, input: EvalEvidenceInput): Promise<EvalEvidenceResult> {
  const { workspaceId, agentId, taskId, runId, taskName, status, summary, detail, durationMs, completedAt } = input;
  try {
    return await database.transaction<EvalEvidenceResult>(async tx => {
      const [updated] = await tx.update(runs).set({
        status: status === "PASS" ? "COMPLETED" : "FAILED", summary: summary.slice(0, 240), completedAt,
      }).where(and(eq(runs.id, runId), eq(runs.workspaceId, workspaceId), eq(runs.agentId, agentId), eq(runs.status, "RUNNING"))).returning({ id: runs.id });
      if (!updated) return { kind: "not-running" };
      const [row] = await tx.insert(evalResults).values({
        workspaceId, taskId, agentId, runId, status, score: status === "PASS" ? 1 : 0,
        detail: detail.slice(0, 600), durationMs,
      }).returning({ id: evalResults.id, status: evalResults.status, score: evalResults.score, detail: evalResults.detail, durationMs: evalResults.durationMs });
      if (!row?.id) throw new Error("Eval result insert was not acknowledged.");
      await tx.insert(events).values({
        workspaceId, agentId, type: status === "SKIPPED" ? "eval.skipped" : status === "ERROR" ? "eval.errored" : "eval.ran",
        detail: status === "ERROR" ? `${taskName}: ${detail.slice(0, 120)}` : `${taskName}: ${status}`,
      });
      return { kind: "recorded", row };
    });
  } catch {
    // A lost commit acknowledgment is not proof of rollback; the caller must not invent a verdict.
    throw new EvalEvidencePersistenceError();
  }
}
