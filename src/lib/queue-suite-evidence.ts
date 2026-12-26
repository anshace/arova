/** The queued suite's durable result boundary; never hold a transaction across model work. */
import { and, eq, isNull, lte, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { evalSuites, events, jobs, suiteRuns } from "../db/schema.ts";
import { afterFailure, backoffMs } from "./jobs.ts";
import type { SuiteCounts, SuiteStatus } from "./suite.ts";
import { buildSuiteRunHistoryValues } from "./suite-history.ts";

export type QueuedSuiteClaim = {
  jobId: string;
  workspaceId: string;
  workerId: string;
  attempt: number;
};
type QueueEvidenceDatabase = Pick<NodePgDatabase, "select" | "update" | "transaction">;
type QueuedSuiteTerminal = {
  suiteId: string;
  agentId: string;
  status: SuiteStatus;
  counts: SuiteCounts;
  benchmarkCaseId?: string | null;
  benchmarkContextId?: string | null;
  expectedTaskCount: number;
  availableTaskCount: number;
  startedAt: Date;
  finishedAt: Date;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Old jobs may have only a subject or only a payload reference, but they may not disagree. */
export function queuedSuiteReference(subject: string | null, payload: unknown): string | null {
  if (subject !== null && !uuid.test(subject)) return null;
  if (payload != null && (typeof payload !== "string" || !uuid.test(payload))) return null;
  if (subject && typeof payload === "string" && subject.toLowerCase() !== payload.toLowerCase()) return null;
  return (typeof payload === "string" ? payload : subject)?.toLowerCase() ?? null;
}

function ownedClaim(claim: QueuedSuiteClaim) {
  return and(
    eq(jobs.id, claim.jobId), eq(jobs.workspaceId, claim.workspaceId), eq(jobs.kind, "eval_suite"),
    eq(jobs.status, "RUNNING"), eq(jobs.workerId, claim.workerId), eq(jobs.attempts, claim.attempt),
  );
}

/** Check ownership before dispatch, not after starting another task. Lease expiry alone does
 * not transfer ownership: ambiguous RUNNING jobs are never automatically reclaimed. */
export async function queuedSuiteClaimCurrent(database: Pick<QueueEvidenceDatabase, "select">, claim: QueuedSuiteClaim) {
  const [current] = await database.select({ id: jobs.id }).from(jobs).where(ownedClaim(claim)).limit(1);
  return !!current;
}

/** Only a known pre-evidence failure is eligible for a retry. Missing/unavailable suite data
 * is terminal, not a successful or retried run. Never put a raw DB/provider error in the queue. */
export async function finishQueuedSuitePreflightFailure(database: Pick<QueueEvidenceDatabase, "update">, claim: QueuedSuiteClaim, maxAttempts: number, reason: "unavailable" | "preflight") {
  const status = reason === "unavailable" ? "FAILED" : afterFailure(claim.attempt, maxAttempts).status;
  const now = new Date();
  const [row] = await database.update(jobs).set({
    status,
    ...(status === "RETRYING" ? { runAt: new Date(now.getTime() + backoffMs(claim.attempt)) } : {}),
    lastError: reason === "unavailable" ? "The scheduled suite or seat is unavailable." : "The scheduled suite could not be prepared.",
    leaseUntil: null, updatedAt: now,
  }).where(ownedClaim(claim)).returning({ id: jobs.id });
  return !!row;
}

export type QueuedSuiteEvidenceResult = "committed" | "not-owned" | "suite-unavailable";

/**
 * Linearize completion against cancellation/worker ownership and suite deletion. Aggregate
 * history, latest summary (unless a later-started run already supplied one), audit event and
 * SUCCEEDED job are all committed or none are. A thrown commit acknowledgment is uncertain:
 * the caller must not retry the attempt or fabricate success from the exception.
 */
export async function persistQueuedSuiteEvidence(database: Pick<QueueEvidenceDatabase, "transaction">, claim: QueuedSuiteClaim, result: QueuedSuiteTerminal): Promise<QueuedSuiteEvidenceResult> {
  const history = buildSuiteRunHistoryValues({ ...result, workspaceId: claim.workspaceId, trigger: "queue" });
  return database.transaction<QueuedSuiteEvidenceResult>(async tx => {
    const [job] = await tx.select({ id: jobs.id }).from(jobs).where(ownedClaim(claim)).limit(1).for("update");
    if (!job) return "not-owned";
    const [suite] = await tx.select({ id: evalSuites.id, name: evalSuites.name }).from(evalSuites).where(and(
      eq(evalSuites.id, result.suiteId), eq(evalSuites.workspaceId, claim.workspaceId), eq(evalSuites.agentId, result.agentId),
    )).limit(1).for("update");
    if (!suite) return "suite-unavailable";
    const [stored] = await tx.insert(suiteRuns).values(history).returning({ id: suiteRuns.id });
    if (!stored?.id) throw new Error("Scheduled suite history was not acknowledged.");
    await tx.update(evalSuites).set({
      ...result.counts, status: result.status, startedAt: result.startedAt, finishedAt: result.finishedAt,
    }).where(and(eq(evalSuites.id, suite.id), eq(evalSuites.workspaceId, claim.workspaceId),
      or(isNull(evalSuites.startedAt), lte(evalSuites.startedAt, result.startedAt))));
    await tx.insert(events).values({
      workspaceId: claim.workspaceId, agentId: result.agentId, type: "suite.scheduled_run",
      detail: `${suite.name}: ${result.status} (${result.counts.passed}/${result.counts.passed + result.counts.failed} scored)`,
    });
    const [completed] = await tx.update(jobs).set({
      status: "SUCCEEDED", lastError: null, leaseUntil: null, updatedAt: result.finishedAt,
    }).where(ownedClaim(claim)).returning({ id: jobs.id });
    if (!completed) throw new Error("Scheduled suite completion was not acknowledged.");
    return "committed";
  });
}
